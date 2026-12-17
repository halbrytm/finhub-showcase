/** #169 M1–M4 and the verifier brief's Agreement table. Invented data only.
 * Fixtures and optional outside-repository SQL mutants are ALWAYS rolled back. */
import { readFileSync, realpathSync } from "node:fs";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Sql, TransactionSql } from "postgres";
import { become, becomeOwner, connect, createUser, inRolledBackTransaction, insertCategory,
  insertTransaction, provision, seedHousehold, type Household } from "../rls/support.ts";
import { indexPairs, lookupCategoryId, type MerchantSettingsFlags } from "../../supabase/functions/_shared/categorise/lookup.ts";
import { deriveTitleKey } from "../../supabase/functions/_shared/normalise/transaction.ts";

let sql: Sql;
beforeAll(async () => { sql = await connect(); });
afterAll(async () => { if (sql) await sql.end(); });
async function run(body: (tx: TransactionSql, h: Household, key: string) => Promise<void>) {
  await inRolledBackTransaction(sql, async tx => {
    if (process.env.FINHUB_169_MUTATION) {
      const path = realpathSync(process.env.FINHUB_169_MUTATION);
      if (!path.startsWith("/private/tmp/finhub-169-verifier/")) throw Error("mutant must be in the throwaway directory");
      await tx.unsafe(readFileSync(path, "utf8"));
    }
    const h = await seedHousehold(tx), key = `INVENTED SETTINGS ${crypto.randomUUID()}`;
    await tx`update public.transactions set merchant_key = ${key}, merchant_source = 'description' where id = ${h.transactionId}`;
    await body(tx, h, key);
  });
}
async function row(tx: TransactionSql, h: Household, key: string, source: string | null, description: string | null = "Invented rent 123") {
  const id = await insertTransaction(tx, h.accountId, h.rawPayloadId);
  await tx`update public.transactions set merchant_key = ${key}, merchant_source = ${source}, description_raw = ${description} where id = ${id}`;
  return id;
}
async function settings(tx: TransactionSql, key: string, mixed: boolean, ask: boolean) {
  await tx`insert into public.merchant_settings(merchant_key, is_mixed, mixed_source, always_ask)
    values (${key}, ${mixed}, ${mixed ? "user" : null}, ${ask})`;
}
function pair(key: string, category: string, title: string | null = null) {
  return { merchantKey: key, titleKey: title, categoryId: category };
}
async function retro(tx: TransactionSql, pairs: ReturnType<typeof pair>[]) {
  return await tx<{ transaction_id: string; category_id: string }[]>`select * from public.merchant_retro_rows(${tx.json(pairs)}::jsonb) order by transaction_id`;
}
async function pick(tx: TransactionSql, h: Household, key: string, title: string | null = null, mixed = false) {
  const plan = { transactions: [{ transactionId: h.transactionId, categoryId: h.categoryId, categorySource: "manual" }],
    pairs: [{ ...pair(key, h.categoryId, title), origin: "user", sourceIds: [h.transactionId] }],
    mixed: mixed ? [{ merchantKey: key, isMixed: true, mixedSource: "automatic", sourceIds: [h.transactionId] }] : [] };
  return (await tx`select public.pick_category(${tx.json(plan)}::jsonb) as answer`)[0]!.answer;
}
async function states(tx: TransactionSql, ids: string[]) {
  return await tx`select id, category_id, category_source from public.transactions where id in ${tx(ids)} order by id`;
}

for (const olderPair of [false, true]) it(`M1 always-ask set by other aal2 member; older plain pair=${olderPair}; closed month stays untouched`, async () => run(async (tx, h, key) => {
  const second = await createUser(tx, "invented-settings-second"); await provision(tx, second);
  const oldCategory = await insertCategory(tx);
  if (olderPair) await tx`insert into public.merchant_categories(merchant_key, category_id, origin) values (${key}, ${oldCategory}, 'user')`;
  const ids = [await row(tx, h, key, "counterparty"), await row(tx, h, key, "description"), await row(tx, h, key, null)];
  const [date] = await tx`select (date_trunc('month', now() at time zone 'Europe/Warsaw') - interval '1 month')::date::text as month`;
  await tx`update public.transactions set transaction_date_resolved = ${date!.month}::date where id = ${ids[0]!}`;
  await become(tx, "authenticated", second);
  await settings(tx, key, false, true);
  await tx`insert into public.closed_months(month, closed_by) values (${date!.month}::date, ${second})`;
  await become(tx, "authenticated", h.memberId);
  expect(await retro(tx, [pair(key, h.categoryId), pair(key, h.categoryId, "INVENTED RENT #")])).toEqual([]);
  const before = await states(tx, ids);
  const result = await pick(tx, h, key);
  expect(result).toMatchObject({ remembered: true, others: [] });
  expect(result.prior.transactions).toHaveLength(1);
  expect(await states(tx, ids)).toEqual(before);
  expect((await states(tx, [h.transactionId]))[0]).toMatchObject({ category_id: h.categoryId, category_source: "manual" });
  expect(await tx`select category_id, title_key from public.merchant_categories where merchant_key = ${key}`).toEqual([{ category_id: h.categoryId, title_key: null }]);
}));

it("M2 mixed plain remember categorises description, never counterparty (including null/blank title)", async () => run(async (tx, h, key) => {
  await settings(tx, key, true, false);
  const card = await row(tx, h, key, "description");
  const transfers = [];
  for (const title of [null, "", " \t\n", "Invented rent 987"]) transfers.push(await row(tx, h, key, "counterparty", title));
  await become(tx, "authenticated", h.memberId);
  const before = await states(tx, transfers);
  expect((await retro(tx, [pair(key, h.categoryId)])).map(r => r.transaction_id).sort()).toEqual([card, h.transactionId].sort());
  const result = await pick(tx, h, key);
  expect(result.others).toEqual([{ merchantKey: key, count: 1 }]);
  expect((await states(tx, [card]))[0]!.category_id).toBe(h.categoryId);
  expect(await states(tx, transfers)).toEqual(before);
}));

it("M2 mixed title remember matches only derived title; null/empty/blank/different titles stay null", async () => run(async (tx, h, key) => {
  await settings(tx, key, true, false);
  const yes = await row(tx, h, key, "counterparty", "  invented\tRENT 987 ");
  const no = [];
  for (const title of [null, "", " \t\n", "Invented fuel 123"]) no.push(await row(tx, h, key, "counterparty", title));
  await become(tx, "authenticated", h.memberId);
  const before = await states(tx, no);
  expect(await retro(tx, [pair(key, h.categoryId, "INVENTED RENT #")])).toEqual([{ transaction_id: yes, category_id: h.categoryId }]);
  const result = await pick(tx, h, key, "INVENTED RENT #");
  expect(result.others).toEqual([{ merchantKey: key, count: 1 }]);
  expect((await states(tx, [yes]))[0]!.category_id).toBe(h.categoryId);
  expect(await states(tx, no)).toEqual(before);
}));

it("M2 mixed-marking in this pick shrinks the initial retro candidates; never broadens the lock set", async () => run(async (tx, h, key) => {
  const card = await row(tx, h, key, "description"), transfer = await row(tx, h, key, "counterparty");
  await become(tx, "authenticated", h.memberId);
  const locked = new Set((await retro(tx, [pair(key, h.categoryId)])).map(r => r.transaction_id));
  const result = await pick(tx, h, key, null, true);
  expect(result.others).toEqual([{ merchantKey: key, count: 1 }]);
  expect(result.prior.transactions.every((r: { transactionId: string }) => locked.has(r.transactionId))).toBe(true);
  expect((await states(tx, [card]))[0]!.category_id).toBe(h.categoryId);
  expect((await states(tx, [transfer]))[0]!.category_id).toBeNull();
  expect((await tx`select is_mixed from public.merchant_settings where merchant_key = ${key}`)[0]!.is_mixed).toBe(true);
}));

it("M3 unknown source at mixed merchant keeps the plain-pair rule (not a transfer)", async () => run(async (tx, h, key) => {
  await settings(tx, key, true, false);
  const unknown = await row(tx, h, key, null, null);
  await become(tx, "authenticated", h.memberId);
  expect((await retro(tx, [pair(key, h.categoryId)])).map(r => r.transaction_id).sort()).toEqual([h.transactionId, unknown].sort());
  await pick(tx, h, key);
  expect((await states(tx, [unknown]))[0]!.category_id).toBe(h.categoryId);
}));

it("M3 unknown source at mixed merchant is still retro-categorised through pick_category", async () => run(async (tx, h, key) => {
  await settings(tx, key, true, false);
  const unknown = await row(tx, h, key, null, null);
  await become(tx, "authenticated", h.memberId);
  const result = await pick(tx, h, key);
  expect((await states(tx, [unknown]))[0]!.category_id).toBe(h.categoryId);
  expect(result.others).toEqual([{ merchantKey: key, count: 1 }]);
}));

it("M3 empty/duplicate keys, title precedence and invoker/search_path/grants remain", async () => run(async (tx, h, key) => {
  const titleCategory = await insertCategory(tx);
  await tx`update public.transactions set description_raw = 'Invented rent 123' where id = ${h.transactionId}`;
  const [metadata] = await tx`select prosecdef, proconfig,
    has_function_privilege('anon', oid, 'execute') as anon_execute,
    has_function_privilege('authenticated', oid, 'execute') as member_execute
    from pg_proc where oid = 'public.merchant_retro_rows(jsonb)'::regprocedure`;
  expect(metadata).toEqual({ prosecdef: false, proconfig: ['search_path=""'], anon_execute: false, member_execute: true });
  await become(tx, "authenticated", h.memberId);
  expect(await retro(tx, [])).toEqual([]);
  const plain = pair(key, h.categoryId), title = pair(key, titleCategory, "INVENTED RENT #");
  expect(await retro(tx, [plain, title, plain, title])).toEqual([{ transaction_id: h.transactionId, category_id: titleCategory }]);
}));

// All combinations are checked against the requested independent TS oracle, not SQL.
// The permitted exception (brief, widened by /cto after round 1): a title pair also matches any row that is not a
// transfer at a mixed merchant.
const flagCases: { label: string; flags: MerchantSettingsFlags | null }[] = [
  { label: "no settings", flags: null },
  ...[false, true].flatMap(isMixed => [false, true].map(alwaysAsk => ({ label: `mixed=${isMixed}, ask=${alwaysAsk}`, flags: { isMixed, alwaysAsk } }))),
];
for (const { label, flags } of flagCases) for (const source of ["counterparty", "description", null] as const) {
  it(`Agreement table: ${label}, source=${source}`, async () => run(async (tx, h, key) => {
    if (flags) await settings(tx, key, flags.isMixed, flags.alwaysAsk);
    // The selected fixture must not pollute this direct-helper comparison.
    await tx`update public.transactions set merchant_key = null, merchant_source = null where id = ${h.transactionId}`;
    const descriptions = ["Invented rent 987", "Invented fuel 123", null, "", " \t\n"];
    const fixtures = [];
    for (const description of descriptions) fixtures.push({ id: await row(tx, h, key, source, description), description });
    const titleCategory = await insertCategory(tx);
    const plain = pair(key, h.categoryId), title = pair(key, titleCategory, "INVENTED RENT #"), otherTitle = pair(key, titleCategory, "INVENTED OTHER #");
    const pairCases = [[], [plain], [title], [plain, title], [otherTitle], [plain, otherTitle]];
    await become(tx, "authenticated", h.memberId);
    const mismatches = [];
    for (const pairs of pairCases) {
      const findPair = indexPairs(pairs);
      const actual = new Map((await retro(tx, pairs)).map(r => [r.transaction_id, r.category_id]));
      for (const fixture of fixtures) {
        let expected = lookupCategoryId({ merchantKey: key, merchantSource: source, descriptionRaw: fixture.description, settings: flags, findPair });
        // /cto ruling after round 1 (F2): AC21a's title-pair match is kept for every row except a transfer at a
        // mixed merchant (M3; the existing AC21a/D-1 tests require it), so the exception covers non-mixed merchants too.
        if (!flags?.alwaysAsk && !(flags?.isMixed && source === "counterparty")) {
          expected = findPair(key, deriveTitleKey(fixture.description)) ?? expected;
        }
        const got = actual.get(fixture.id) ?? null;
        // Agreement asks for the selected ROW SET; category precedence has its own M3 assertion.
        if ((got === null) !== (expected === null)) mismatches.push({ description: fixture.description, pairs: pairs.map(p => p.titleKey), expected, got });
      }
    }
    expect(mismatches).toEqual([]);
    await becomeOwner(tx);
  }));
}
