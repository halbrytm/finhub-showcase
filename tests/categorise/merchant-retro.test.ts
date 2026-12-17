/** AC21/AC21a and D-1..D-4. Expectations come from the amended spec, not its SQL.
 * Invented fixtures and optional mutant definitions are always rolled back together. */
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Sql, TransactionSql } from "postgres";
import { attempt, become, becomeOwner, connect, createUser, inRolledBackTransaction, insertCategory, insertTransaction, provision, seedHousehold, type Household } from "../rls/support.ts";
import { deriveTitleKey } from "../../supabase/functions/_shared/normalise/transaction.ts";
import type { PriorState } from "../../supabase/functions/_shared/categorise/memory.ts";
// CZĘŚCI 3.4 (migration 20261109200600) revoked save_split and the member's split_save_requests insert: a member splits
// through save_czesci (tests/czesci-ui/split-seed.ts); the split here is a fixture, not the subject.
import { saveSplitAsMember } from "../czesci-ui/split-seed.ts";

let sql: Sql;
beforeAll(async () => { sql = await connect(); });
afterAll(async () => { if (sql) await sql.end(); });
async function run(body: (tx: TransactionSql, h: Household, key: string) => Promise<void>) {
  await inRolledBackTransaction(sql, async tx => {
    const path = process.env.FINHUB_RETRO_MUTATION;
    if (path) {
      if (!path.startsWith("/tmp/finhub-merchant-verifier/")) throw Error("mutation must be outside repository");
      await tx.unsafe(readFileSync(path, "utf8"));
    }
    const h = await seedHousehold(tx), key = `INVENTED RETRO ${crypto.randomUUID()}`;
    await tx`update public.transactions set merchant_key = ${key}, merchant_source = 'description' where id = ${h.transactionId}`;
    await body(tx, h, key);
  });
}
async function extra(tx: TransactionSql, h: Household, key: string, date = "2026-02-04", description: string | null = "Invented rent 123") {
  const id = await insertTransaction(tx, h.accountId, h.rawPayloadId);
  await tx`update public.transactions set merchant_key = ${key}, description_raw = ${description},
    transaction_date_resolved = ${date}::date where id = ${id}`;
  return id;
}
function plan(h: Household, key: string, remember = true, title: string | null = null) {
  return { transactions: [{ transactionId: h.transactionId, categoryId: h.categoryId, categorySource: "manual" }],
    pairs: remember ? [{ merchantKey: key, titleKey: title, categoryId: h.categoryId, origin: "user", sourceIds: [h.transactionId] }] : [], mixed: [] };
}
async function pick(tx: TransactionSql, value: object) {
  return (await tx<{ answer: { prior: PriorState; others: { merchantKey: string; count: number }[]; remembered: boolean } }[]>`select public.pick_category(${tx.json(JSON.parse(JSON.stringify(value)))}::jsonb) as answer`)[0]!.answer;
}
async function state(tx: TransactionSql, id: string) {
  return (await tx`select category_id, category_source from public.transactions where id = ${id}`)[0]!;
}

it("merchant-retro AC21: protects manual, import and merchant categorised rows even on the remembered category", async () => run(async (tx, h, key) => {
  const old = await insertCategory(tx);
  const ids = [];
  for (const source of ["manual", "import", "merchant"]) {
    const id = await extra(tx, h, key); ids.push(id);
    await tx`update public.transactions set category_id = ${source === "merchant" ? h.categoryId : old}, category_source = ${source} where id = ${id}`;
  }
  const before = await tx`select * from public.transactions where id in ${tx(ids)} order by id`;
  await become(tx, "authenticated", h.memberId); const result = await pick(tx, plan(h, key));
  expect(result.others).toEqual([]);
  expect(await tx`select * from public.transactions where id in ${tx(ids)} order by id`).toEqual(before);
}));

it("merchant-retro AC21a/D-4: any date, exact prior sources, picked-once count, one undo restores all", async () => run(async (tx, h, key) => {
  const ids = [];
  // A null category with a historical source is still uncategorised by the app's rule.
  for (const [date, source] of [["2026-01-01", null], ["2026-02-03", "import"], ["2026-10-01", "manual"]] as const) {
    const id = await extra(tx, h, key, date); ids.push(id);
    await tx`update public.transactions set category_source = ${source} where id = ${id}`;
  }
  const before = await tx`select id, category_id, category_source from public.transactions where id = any(${[...ids, h.transactionId]}::uuid[]) order by id`;
  await become(tx, "authenticated", h.memberId);
  const result = await pick(tx, plan(h, key));
  expect(result.others).toEqual([{ merchantKey: key, count: 3 }]);
  expect(result.prior.transactions).toHaveLength(4);
  expect(new Set(result.prior.transactions.map(r => r.transactionId)).size).toBe(4);
  for (const id of ids) expect(await state(tx, id)).toEqual({ category_id: h.categoryId, category_source: "merchant" });
  expect(await state(tx, h.transactionId)).toEqual({ category_id: h.categoryId, category_source: "manual" });
  await tx`select public.undo_pick(${tx.json(JSON.parse(JSON.stringify(result.prior)))}::jsonb)`;
  expect(await tx`select id, category_id, category_source from public.transactions where id = any(${[...ids, h.transactionId]}::uuid[]) order by id`).toEqual(before);
  expect(await tx`select * from public.merchant_categories where merchant_key = ${key}`).toEqual([]);
}));

it("merchant-retro D-1: title pair matches normalised digits/case/whitespace, not different or absent title or merchant", async () => run(async (tx, h, key) => {
  const matching = await extra(tx, h, key, "2026-02-01", "  invented\tRENT 987 ");
  const excluded = [await extra(tx, h, key, undefined, "Invented fuel 123"), await extra(tx, h, key, undefined, null),
    await extra(tx, h, key, undefined, " \n "), await extra(tx, h, `${key} OTHER`)];
  await become(tx, "authenticated", h.memberId);
  const answer = await pick(tx, plan(h, key, true, "INVENTED RENT #"));
  expect(answer.others).toEqual([{ merchantKey: key, count: 1 }]);
  expect(await state(tx, matching)).toEqual({ category_id: h.categoryId, category_source: "merchant" });
  for (const id of excluded) expect((await state(tx, id)).category_id).toBeNull();
}));

it("merchant-retro D-2: remember off writes only the selected transaction", async () => run(async (tx, h, key) => {
  const other = await extra(tx, h, key);
  await become(tx, "authenticated", h.memberId);
  const result = await pick(tx, plan(h, key, false));
  expect(result.others).toEqual([]); expect(result.prior.transactions).toHaveLength(1);
  expect(await state(tx, other)).toEqual({ category_id: null, category_source: null });
  expect((await state(tx, h.transactionId)).category_id).toBe(h.categoryId);
}));

it("merchant-retro D-3: only pending holds count, excluded and split rows do not", async () => run(async (tx, h, key) => {
  const pending = await extra(tx, h, key), expired = await extra(tx, h, key), pairedHold = await extra(tx, h, key);
  const ignored = await extra(tx, h, key), split = await extra(tx, h, key);
  for (const id of [pending, expired, pairedHold]) await tx`update public.transactions set status = 'HOLD', booking_date = null, hold_state = 'pending' where id = ${id}`;
  await tx`update public.transactions set hold_state = 'expired' where id = ${expired}`;
  await tx`update public.transactions set hold_state = 'paired', paired_with = ${h.transactionId} where id = ${pairedHold}`;
  await tx`update public.transactions set excluded_from_totals = true where id = ${ignored}`;
  const part = await insertCategory(tx);
  await become(tx, "authenticated", h.memberId);
  await saveSplitAsMember(tx, split, h.categoryId, [{ categoryId: part, amountMinor: 100 }]);
  // Adversarial stored-row shape: the UI requires a categorised remainder. Owner-only setup
  // makes it null to exercise the independent unsplit condition, not merely the category guard.
  await becomeOwner(tx);
  await tx`select set_config('finhub.split_save', ${split}, true)`;
  await tx`update public.transactions set category_id = null, category_source = null where id = ${split}`;
  await tx`select set_config('finhub.split_save', '', true)`;
  await become(tx, "authenticated", h.memberId);
  const result = await pick(tx, plan(h, key));
  expect(result.others).toEqual([{ merchantKey: key, count: 1 }]);
  expect(await state(tx, pending)).toEqual({ category_id: h.categoryId, category_source: "merchant" });
  for (const id of [expired, pairedHold, ignored, split]) expect((await state(tx, id)).category_id).toBeNull();
}));

it("merchant-retro D-4: stale recategorised retro row restores prior; a later split refuses whole undo with SP014", async () => run(async (tx, h, key) => {
  const other = await extra(tx, h, key), next = await insertCategory(tx), part = await insertCategory(tx);
  const second = await createUser(tx, "invented-retro-second"); await provision(tx, second);
  await become(tx, "authenticated", h.memberId);
  const result = await pick(tx, plan(h, key));
  await become(tx, "authenticated", second);
  await tx`update public.transactions set category_id = ${next}, category_source = 'manual' where id = ${other}`;
  await become(tx, "authenticated", h.memberId);
  await tx`select public.undo_pick(${tx.json(JSON.parse(JSON.stringify(result.prior)))}::jsonb)`;
  expect(await state(tx, other)).toEqual({ category_id: null, category_source: null });
  const again = await pick(tx, plan(h, key));
  await become(tx, "authenticated", second);
  await saveSplitAsMember(tx, other, h.categoryId, [{ categoryId: part, amountMinor: 100 }]);
  await become(tx, "authenticated", h.memberId);
  const before = await tx`select id, category_id, category_source from public.transactions where id in (${h.transactionId}, ${other}) order by id`;
  const refused = await attempt(tx, sp => sp`select public.undo_pick(${sp.json(JSON.parse(JSON.stringify(again.prior)))}::jsonb)`);
  expect(refused.code).toBe("SP014");
  expect(await tx`select id, category_id, category_source from public.transactions where id in (${h.transactionId}, ${other}) order by id`).toEqual(before);
  expect(await tx`select * from public.merchant_categories where merchant_key = ${key}`).toHaveLength(1);
}));

it("merchant-retro AC25: failing on a retro write rolls back pick, pair, retro rows and audit log", async () => run(async (tx, h, key) => {
  const other = await extra(tx, h, key);
  await tx.unsafe(`create function public.test_retro_refusal() returns trigger language plpgsql as $$ begin if new.category_source = 'merchant' then raise exception 'invented retro refusal'; end if; return new; end $$`);
  await tx.unsafe(`create trigger test_retro_refusal before update on public.transactions for each row execute function public.test_retro_refusal()`);
  const before = await tx`select * from public.activity_log order by id`;
  await become(tx, "authenticated", h.memberId);
  const result = await attempt(tx, sp => sp`select public.pick_category(${sp.json(plan(h, key))}::jsonb)`);
  expect(result.message).toContain("invented retro refusal");
  for (const id of [h.transactionId, other]) expect((await state(tx, id)).category_id).toBeNull();
  expect(await tx`select * from public.merchant_categories where merchant_key = ${key}`).toEqual([]);
  await becomeOwner(tx); expect(await tx`select * from public.activity_log order by id`).toEqual(before);
}));

for (const input of [null, "", " \t\n\r\v\f", "Rent 123 for 0004", "żółć łódź １２٣", "a\u00a0\u1680\u2000\u200a\u2028\u2029\u202f\u205f\u3000\ufeffb", "Straße 123", "ﬃ 42"]) {
  it(`merchant-retro SQL/TypeScript title key parity: ${JSON.stringify(input)}`, async () => {
    const [row] = await sql`select public.derive_title_key(${input}) as key`;
    expect(row!.key).toBe(deriveTitleKey(input));
  });
}
it("merchant-retro AC21a: title-key case expansion matches the same key as the remembered TypeScript pair", async () => run(async (tx, h, key) => {
  const other = await extra(tx, h, key, undefined, "Invented Straße 987");
  await become(tx, "authenticated", h.memberId);
  const result = await pick(tx, plan(h, key, true, deriveTitleKey("Invented Straße 123")));
  expect(result.others).toEqual([{ merchantKey: key, count: 1 }]);
  expect((await state(tx, other)).category_id).toBe(h.categoryId);
}));

it("merchant-retro access: helper cannot reveal candidates to aal1 or outsider; refused picks leave all rows alone", async () => run(async (tx, h, key) => {
  const other = await extra(tx, h, key);
  const keys = [{ merchantKey: key, titleKey: null, categoryId: h.categoryId }];
  for (const [user, aal] of [[h.memberId, "aal1"], [h.outsiderId, "aal2"]] as const) {
    await become(tx, "authenticated", user, aal);
    expect(await tx`select * from public.merchant_retro_rows(${tx.json(keys)}::jsonb)`).toEqual([]);
    const refused = await attempt(tx, sp => sp`select public.pick_category(${sp.json(plan(h, key))}::jsonb)`);
    expect(refused.refused).toBe(true);
    await becomeOwner(tx);
  }
  for (const id of [h.transactionId, other]) expect(await state(tx, id)).toEqual({ category_id: null, category_source: null });
  await become(tx, "authenticated", h.memberId);
  expect(await tx`select * from public.merchant_retro_rows(${tx.json(keys)}::jsonb)`).toHaveLength(2);
}));
