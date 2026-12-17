/**
 * Job 4 step 2.3 verifier — AC16 at the database, from the criterion's own words:
 *
 *   WHEN a member chooses "Usuń z pamięci" on a settings-only row, the merchant shall have no
 *   `merchant_settings` row with `always_ask`, `is_mixed` or a member's "no" left, the row shall
 *   leave the list, and the next sync and job 1's AC24 shall treat the merchant as never touched.
 *
 * "Never touched" is checked by comparison, not by restating the implementation: every case runs
 * a TARGET merchant (settings-only, then forgotten) beside a CONTROL merchant that never had a
 * settings row, gives both the same plain pair and transactions, and requires the same answer from
 *   - the next sync: the sync's own lookup (`_shared/categorise/lookup.ts`
 *     `planMerchantCategories`), fed from the rows the database then holds;
 *   - job 1's AC24: job 1's pick path (`planPick` fed from the member's own reads, then the real
 *     `pick_category` RPC), a different category on a transfer.
 * "The row leaves the list" and "the Więcej count drops" use the screen's own pure rule
 * (`_shared/categories/sprzedawcy.ts` `buildRows`, `countRows`) over the member's reads; the
 * browser half is tests/e2e/sprzedawcy-kategorie-owner-calls.spec.ts.
 *
 * Every test runs in a transaction that is always rolled back (tests/rls/support.ts): the
 * database is left exactly as found. Every value is invented.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql, TransactionSql } from "postgres";

import { planMerchantCategories, type ArrivedTransaction } from "../../supabase/functions/_shared/categorise/lookup.ts";
import { planPick, type MerchantMemory, type StoredPair, type StoredSettings } from "../../supabase/functions/_shared/categorise/memory.ts";
import { buildRows, countRows } from "../../supabase/functions/_shared/categories/sprzedawcy.ts";
import {
  attempt,
  become,
  becomeOwner,
  connect,
  createUser,
  inRolledBackTransaction,
  provision,
  seedHousehold,
  type Household,
} from "../rls/support.ts";

let sql: Sql;
beforeAll(async () => { sql = await connect(); }, 30_000);
afterAll(async () => { if (sql) await sql.end({ timeout: 5 }); });

const u = () => crypto.randomUUID().slice(0, 8);

type Variant = { name: string; isMixed: boolean; source: "import" | "automatic" | "user" | null; alwaysAsk: boolean };
/** Every settings-only state a row can be in (the brief's list, plus combinations). */
const VARIANTS: Variant[] = [
  { name: "always-ask", isMixed: false, source: null, alwaysAsk: true },
  { name: "automatically mixed", isMixed: true, source: "automatic", alwaysAsk: false },
  { name: "mixed by import", isMixed: true, source: "import", alwaysAsk: false },
  { name: "mixed by a member", isMixed: true, source: "user", alwaysAsk: false },
  { name: "a member's 'no' + always-ask", isMixed: false, source: "user", alwaysAsk: true },
  { name: "automatically mixed + always-ask", isMixed: true, source: "automatic", alwaysAsk: true },
  { name: "mixed by import + always-ask", isMixed: true, source: "import", alwaysAsk: true },
  { name: "mixed by a member + always-ask", isMixed: true, source: "user", alwaysAsk: true },
];

async function category(tx: TransactionSql): Promise<string> {
  const [row] = await tx<{ id: string }[]>`insert into public.categories (name) values (${`Wymyslona AC16 ${u()}`}) returning id`;
  return row!.id;
}
async function settingsRow(tx: TransactionSql, key: string, v: Pick<Variant, "isMixed" | "source" | "alwaysAsk">, updatedBy: string | null = null) {
  await tx`insert into public.merchant_settings (merchant_key, is_mixed, mixed_source, always_ask, updated_by)
    values (${key}, ${v.isMixed}, ${v.source}, ${v.alwaysAsk}, ${updatedBy})`;
}
async function plainPair(tx: TransactionSql, key: string, categoryId: string, title: string | null = null): Promise<string> {
  const [row] = await tx<{ id: string }[]>`insert into public.merchant_categories (merchant_key, title_key, category_id, origin)
    values (${key}, ${title}, ${categoryId}, 'import') returning id`;
  return row!.id;
}
async function settingsCount(tx: TransactionSql, key: string): Promise<number> {
  const [row] = await tx<{ n: number }[]>`select count(*)::int as n from public.merchant_settings where merchant_key = ${key}`;
  return row!.n;
}
async function settingsOf(tx: TransactionSql, key: string) {
  const [row] = await tx<{ is_mixed: boolean; mixed_source: string | null; always_ask: boolean }[]>`
    select is_mixed, mixed_source, always_ask from public.merchant_settings where merchant_key = ${key}`;
  return row;
}
async function tableImage(tx: TransactionSql, name: "merchant_categories" | "merchant_settings"): Promise<{ r: { merchant_key: string } }[]> {
  const rows = name === "merchant_categories"
    ? await tx<{ r: { merchant_key: string } }[]>`select to_jsonb(t) as r from public.merchant_categories t order by t.id`
    : await tx<{ r: { merchant_key: string } }[]>`select to_jsonb(t) as r from public.merchant_settings t order by t.merchant_key`;
  return [...rows];
}
async function transaction(tx: TransactionSql, h: Household, key: string, title: string, categoryId: string | null, date: string): Promise<string> {
  const [row] = await tx<{ id: string }[]>`insert into public.transactions
    (account_id, entry_reference, booking_date, transaction_date_resolved, status, amount_minor, currency,
     direction, raw_payload_id, merchant_key, merchant_display, merchant_source, description_raw, category_id, category_source)
    values (${h.accountId}, ${`wymyslony-ac16-${crypto.randomUUID()}`}, ${date}, ${date}, 'BOOK', 1999, 'PLN', 'DBIT',
      ${h.rawPayloadId}, ${key}, 'Wymyslony sprzedawca', 'counterparty', ${title}, ${categoryId}, ${categoryId ? "import" : null})
    returning id`;
  return row!.id;
}

/** The next sync's answer for each arrival, from the rows the database holds now (as the owner, as the sync reads). */
async function nextSync(tx: TransactionSql, arrivals: ArrivedTransaction[]): Promise<(string | null)[]> {
  const keys = [...new Set(arrivals.map((a) => a.merchantKey!))];
  const settings = await tx<{ merchant_key: string; is_mixed: boolean; always_ask: boolean }[]>`
    select merchant_key, is_mixed, always_ask from public.merchant_settings where merchant_key in ${tx(keys)}`;
  const pairs = await tx<{ merchant_key: string; title_key: string | null; category_id: string }[]>`
    select merchant_key, title_key, category_id from public.merchant_categories where merchant_key in ${tx(keys)}`;
  const plan = planMerchantCategories(arrivals,
    settings.map((s) => ({ merchantKey: s.merchant_key, isMixed: s.is_mixed, alwaysAsk: s.always_ask })),
    pairs.map((p) => ({ merchantKey: p.merchant_key, titleKey: p.title_key, categoryId: p.category_id })));
  const byId = new Map<string, string>();
  for (const a of plan) for (const id of a.transactionIds) byId.set(id, a.categoryId);
  return arrivals.map((a) => byId.get(a.id) ?? null);
}
const transfer = (key: string, title: string): ArrivedTransaction =>
  ({ id: crypto.randomUUID(), merchantKey: key, merchantSource: "counterparty", descriptionRaw: title });
const cardPayment = (key: string): ArrivedTransaction =>
  ({ id: crypto.randomUUID(), merchantKey: key, merchantSource: "description", descriptionRaw: "Wymyslony zakup" });

/** Job 1's pick path under the CURRENT role (a member): read the merchant state, plan, call pick_category. */
async function pickAsMember(tx: TransactionSql, transactionId: string, categoryId: string, remember: boolean) {
  const [t] = await tx<{ id: string; origin: "bank" | "manual"; merchant_key: string; merchant_source: "counterparty" | "description" | null;
    description_raw: string | null; category_id: string | null; category_source: string | null }[]>`
    select id, origin, merchant_key, merchant_source, description_raw, category_id, category_source
    from public.transactions where id = ${transactionId}`;
  const pairs = await tx<{ title_key: string | null; category_id: string; origin: "import" | "user" }[]>`
    select title_key, category_id, origin from public.merchant_categories where merchant_key = ${t!.merchant_key}`;
  const [s] = await tx<{ is_mixed: boolean; always_ask: boolean; mixed_source: StoredSettings["mixedSource"] }[]>`
    select is_mixed, always_ask, mixed_source from public.merchant_settings where merchant_key = ${t!.merchant_key}`;
  const plain = pairs.find((p) => p.title_key === null);
  let other: string | null = null;
  if (plain && t!.merchant_source === "counterparty") {
    const [o] = await tx<{ description_raw: string }[]>`select description_raw from public.transactions
      where merchant_key = ${t!.merchant_key} and merchant_source = 'counterparty' and category_id = ${plain.category_id}
        and id <> ${transactionId} and description_raw is not null
      order by transaction_date_resolved desc, id desc limit 1`;
    other = o?.description_raw ?? null;
  }
  const memory: MerchantMemory = {
    merchantKey: t!.merchant_key,
    pairs: pairs.map((p): StoredPair => ({ merchantKey: t!.merchant_key, titleKey: p.title_key, categoryId: p.category_id, origin: p.origin })),
    settings: s ? { merchantKey: t!.merchant_key, isMixed: s.is_mixed, alwaysAsk: s.always_ask, mixedSource: s.mixed_source } : null,
    otherTransferDescription: other,
  };
  const plan = planPick({
    categoryId, remember,
    transactions: [{ id: t!.id, origin: t!.origin, merchantKey: t!.merchant_key, merchantSource: t!.merchant_source,
      descriptionRaw: t!.description_raw, currentCategoryId: t!.category_id, currentCategorySource: t!.category_source as never }],
    merchants: [memory],
  });
  await tx`select public.pick_category(${tx.json(JSON.parse(JSON.stringify(plan.writes)))}::jsonb)`;
}

/** What Sprzedawcy lists and what Więcej counts, from the member's own reads, by the screen's rule. */
async function screen(tx: TransactionSql, memberId: string) {
  const pairs = await tx<{ id: string; merchant_key: string; title_key: string | null; category_id: string; origin: "import" | "user"; updated_by: string | null }[]>`
    select id, merchant_key, title_key, category_id, origin, updated_by from public.merchant_categories`;
  const settings = await tx<{ merchant_key: string; is_mixed: boolean; always_ask: boolean; mixed_source: "import" | "automatic" | "user" | null; updated_by: string | null }[]>`
    select merchant_key, is_mixed, always_ask, mixed_source, updated_by from public.merchant_settings`;
  const p = pairs.map((r) => ({ id: r.id, merchantKey: r.merchant_key, titleKey: r.title_key, categoryId: r.category_id, origin: r.origin, updatedBy: r.updated_by }));
  const s = settings.map((r) => ({ merchantKey: r.merchant_key, isMixed: r.is_mixed, alwaysAsk: r.always_ask, mixedSource: r.mixed_source, updatedBy: r.updated_by }));
  const rows = buildRows({ pairs: p, settings: s, merchants: [], counts: [], categories: [], profiles: new Map(), currentUserId: memberId });
  return { rowKeys: rows.map((r) => r.key), count: countRows(p, s) };
}

// ---------------------------------------------------------------------------

describe("AC16: 'Usuń z pamięci' on a settings-only row forgets everything about the merchant", () => {
  for (const v of VARIANTS) {
    it(`${v.name}: no settings row is left, the row leaves the list, the count drops by one`, async () => {
      await inRolledBackTransaction(sql, async (tx) => {
        const h = await seedHousehold(tx);
        const target = `WYMYSLONY AC16 ${u()}`;
        await settingsRow(tx, target, v, h.memberId);

        await become(tx, "authenticated", h.memberId);
        const before = await screen(tx, h.memberId);
        expect(before.rowKeys, "precondition: the settings-only row is listed").toContain(`settings:${target}`);
        await tx`select public.forget_merchant_settings(${target})`;
        const after = await screen(tx, h.memberId);
        await becomeOwner(tx);

        expect(await settingsCount(tx, target), "a merchant_settings row survived").toBe(0);
        expect(after.rowKeys).not.toContain(`settings:${target}`);
        expect(after.count).toBe(before.count - 1);
      });
    });

    it(`${v.name}: the next sync and job 1's AC24 then answer exactly as for a merchant never touched`, async () => {
      await inRolledBackTransaction(sql, async (tx) => {
        const h = await seedHousehold(tx);
        const plainCategory = await category(tx);
        const picked = await category(tx);
        const target = `WYMYSLONY AC16 CEL ${u()}`;
        const control = `WYMYSLONY AC16 KONTROLA ${u()}`;
        await settingsRow(tx, target, v, h.memberId);

        await become(tx, "authenticated", h.memberId);
        await tx`select public.forget_merchant_settings(${target})`;
        await becomeOwner(tx);

        // The same memory and history for both: a plain pair and a transfer carrying it.
        const ids: Record<string, string> = {};
        for (const key of [target, control]) {
          await plainPair(tx, key, plainCategory);
          await transaction(tx, h, key, "Wymyslony abonament 1", plainCategory, "2026-01-05");
          ids[key] = await transaction(tx, h, key, "Wymyslona inna oplata 7", null, "2026-02-05");
        }

        // The next sync: a transfer with an unseen title and a card payment, at each merchant.
        const answers = await nextSync(tx, [
          transfer(target, "Wymyslony nowy tytul 3"), cardPayment(target),
          transfer(control, "Wymyslony nowy tytul 3"), cardPayment(control),
        ]);
        expect(answers[2], "control: an untouched merchant answers from its plain pair").toBe(plainCategory);
        expect(answers[3]).toBe(plainCategory);
        expect([answers[0], answers[1]], "the forgotten merchant must answer as the untouched one").toEqual([answers[2], answers[3]]);

        // Job 1's AC24: a different category on a transfer marks an untouched merchant mixed automatically.
        await become(tx, "authenticated", h.memberId);
        await pickAsMember(tx, ids[control]!, picked, false);
        await pickAsMember(tx, ids[target]!, picked, false);
        await becomeOwner(tx);
        const controlAfter = await settingsOf(tx, control);
        expect(controlAfter, "control: AC24 applies to an untouched merchant").toMatchObject({ is_mixed: true, mixed_source: "automatic" });
        expect(await settingsOf(tx, target), "the forgotten merchant must be mixed by AC24 like the untouched one").toEqual(controlAfter);
      });
    });
  }

  it("the trap: a member's 'no' does not survive — a merchant turned off, stripped to settings-only, then forgotten, is mixed by AC24 again", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const plainCategory = await category(tx);
      const picked = await category(tx);
      const key = `WYMYSLONY AC16 NIE ${u()}`;
      const pairId = await plainPair(tx, key, plainCategory);
      // The member says "no", turns always-ask on, removes the pair: a settings-only row (always-ask) carrying a "no".
      await become(tx, "authenticated", h.memberId);
      await tx`select public.set_mixed(${key}, false)`;
      await tx`select public.set_always_ask(${key}, true)`;
      await tx`select public.delete_pair(${pairId}::uuid)`;
      expect((await screen(tx, h.memberId)).rowKeys).toContain(`settings:${key}`);
      await tx`select public.forget_merchant_settings(${key})`;
      await becomeOwner(tx);
      expect(await settingsCount(tx, key)).toBe(0);

      await plainPair(tx, key, plainCategory);
      await transaction(tx, h, key, "Wymyslony czynsz 1", plainCategory, "2026-01-05");
      const t = await transaction(tx, h, key, "Wymyslona kaucja 2", null, "2026-02-05");
      await become(tx, "authenticated", h.memberId);
      await pickAsMember(tx, t, picked, false);
      await becomeOwner(tx);
      expect(await settingsOf(tx, key)).toMatchObject({ is_mixed: true, mixed_source: "automatic" });
    });
  });

  it("a bare 'no' with no pair: forget leaves nothing (whether or not it is listed)", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const key = `WYMYSLONY AC16 GOLE NIE ${u()}`;
      await settingsRow(tx, key, { isMixed: false, source: "user", alwaysAsk: false }, h.memberId);
      await become(tx, "authenticated", h.memberId);
      await tx`select public.forget_merchant_settings(${key})`;
      await becomeOwner(tx);
      expect(await settingsCount(tx, key)).toBe(0);
    });
  });
});

describe("AC16 adversarial", () => {
  it("only the target goes: other merchants' settings rows (every kind, including near-identical keys) and every pair are untouched", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const tag = u();
      const target = `WYMYSLONY AC16 Cel% ${tag}`;
      await settingsRow(tx, target, { isMixed: true, source: "user", alwaysAsk: true }, h.memberId);
      const others = [
        `WYMYSLONY AC16 Cel% ${tag}X`, `wymyslony ac16 cel% ${tag}`, ` WYMYSLONY AC16 Cel% ${tag}`,
        `WYMYSLONY AC16 Cel% ${tag} `, `WYMYSLONY AC16 Cel_ ${tag}`, `WYMYSLONY AC16 CelAB ${tag}`,
      ];
      for (const [i, key] of others.entries()) await settingsRow(tx, key, VARIANTS[i % VARIANTS.length]!, h.memberId);
      await plainPair(tx, others[0]!, h.categoryId);
      const settingsBefore = await tableImage(tx, "merchant_settings");
      const pairsBefore = await tableImage(tx, "merchant_categories");

      await become(tx, "authenticated", h.memberId);
      await tx`select public.forget_merchant_settings(${target})`;
      await becomeOwner(tx);

      expect(await settingsCount(tx, target)).toBe(0);
      const expected = settingsBefore.filter((r) => r.r.merchant_key !== target);
      expect(await tableImage(tx, "merchant_settings")).toEqual(expected);
      expect(await tableImage(tx, "merchant_categories")).toEqual(pairsBefore);
    });
  });

  it("the other member can forget a row the first member set", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const second = await createUser(tx, "drugi-czlonek-ac16");
      await provision(tx, second);
      const key = `WYMYSLONY AC16 DRUGI ${u()}`;
      await become(tx, "authenticated", h.memberId);
      await tx`select public.set_always_ask(${key}, true)`;
      await tx`select public.set_mixed(${key}, true)`;
      await become(tx, "authenticated", second);
      await tx`select public.forget_merchant_settings(${key})`;
      await becomeOwner(tx);
      expect(await settingsCount(tx, key)).toBe(0);
    });
  });

  it("a merchant with pairs AND settings (not a settings-only row per §4.2): the RPC touches no pair", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const key = `WYMYSLONY AC16 PARY ${u()}`;
      await settingsRow(tx, key, { isMixed: true, source: "automatic", alwaysAsk: true }, h.memberId);
      await plainPair(tx, key, h.categoryId);
      await plainPair(tx, key, h.categoryId, "WYMYSLONY TYTUL #");
      // §4.2: such a merchant is listed by its pairs only, not as a settings-only row.
      await become(tx, "authenticated", h.memberId);
      expect((await screen(tx, h.memberId)).rowKeys).not.toContain(`settings:${key}`);
      await becomeOwner(tx);
      const pairsBefore = await tableImage(tx, "merchant_categories");
      await become(tx, "authenticated", h.memberId);
      await tx`select public.forget_merchant_settings(${key})`;
      await becomeOwner(tx);
      expect(await tableImage(tx, "merchant_categories")).toEqual(pairsBefore);
    });
  });

  it("no one but a household member at aal2 can forget: outsider, aal1 member and anon leave the row", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const key = `WYMYSLONY AC16 OBCY ${u()}`;
      await settingsRow(tx, key, { isMixed: true, source: "user", alwaysAsk: true }, h.memberId);
      const cases: [string, () => Promise<void>][] = [
        ["outsider", () => become(tx, "authenticated", h.outsiderId)],
        ["member at aal1", () => become(tx, "authenticated", h.memberId, "aal1")],
        ["anon", () => become(tx, "anon", null)],
      ];
      for (const [who, as] of cases) {
        await as();
        await attempt(tx, (sp) => sp`select public.forget_merchant_settings(${key})`);
        await becomeOwner(tx);
        expect(await settingsOf(tx, key), who).toEqual({ is_mixed: true, mixed_source: "user", always_ask: true });
      }
    });
  });
});
