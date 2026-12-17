/**
 * Independent verification of job 4 step 2.1 (.ai/specs/2026-09-29-job4-teach-the-app.md:
 * AC10–AC15 at the database, §4.2 row sheet, §6 the merchant_settings widening, §7, §8, S4),
 * as SQL roles over one connection.
 *
 * Every test runs inside a transaction that is always rolled back (tests/rls/support.ts), so the
 * database is left exactly as found. Every fixture value is invented.
 *
 * Expectations come from the spec's words. The migration was read for names only (function
 * names, argument names, the FH007–FH010 codes its header promises the screen).
 *
 * "The next sync" is driven through the sync's own pure lookup
 * (`_shared/categorise/lookup.ts` `planMerchantCategories`) fed from the rows the database holds,
 * which is exactly what `supabase/functions/sync/index.ts` does. "The pick path" is job 1's
 * `planPick` (`_shared/categorise/memory.ts`) fed from the merchant state read under the member's
 * own session, then the real `pick_category` RPC — what `src/lib/transakcje/pick.ts` does.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql, TransactionSql } from "postgres";

import {
  planMerchantCategories,
  type ArrivedTransaction,
} from "../../supabase/functions/_shared/categorise/lookup.ts";
import {
  planPick,
  type MerchantMemory,
  type StoredPair,
  type StoredSettings,
} from "../../supabase/functions/_shared/categorise/memory.ts";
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
const FIVE = [
  "set_pair_category(uuid,uuid)",
  "delete_pair(uuid)",
  "set_always_ask(text,boolean)",
  "set_mixed(text,boolean,text,uuid)",
  "forget_merchant_settings(text)",
] as const;

type Settings = { is_mixed: boolean; mixed_source: string | null; always_ask: boolean; updated_by: string | null };
type PairRow = { id: string; merchant_key: string; title_key: string | null; category_id: string; origin: string; updated_by: string | null };
type Log = { id: string; actor: string | null; entity: string; entity_id: string; action: string; field: string | null; source: string };

async function cat(tx: TransactionSql, opts: { active?: boolean } = {}): Promise<string> {
  const [row] = await tx<{ id: string }[]>`insert into public.categories (name, active)
    values (${`Wymyslona kategoria ${u()}`}, ${opts.active ?? true}) returning id`;
  return row!.id;
}
async function pairOf(tx: TransactionSql, key: string, categoryId: string, title: string | null = null,
  origin: "import" | "user" = "import"): Promise<string> {
  const [row] = await tx<{ id: string }[]>`insert into public.merchant_categories
    (merchant_key, title_key, category_id, origin) values (${key}, ${title}, ${categoryId}, ${origin}) returning id`;
  return row!.id;
}
async function settingsRow(tx: TransactionSql, key: string, isMixed: boolean, source: string | null, alwaysAsk = false) {
  await tx`insert into public.merchant_settings (merchant_key, is_mixed, mixed_source, always_ask)
    values (${key}, ${isMixed}, ${source}, ${alwaysAsk})`;
}
async function settingsOf(tx: TransactionSql, key: string): Promise<Settings | undefined> {
  const [row] = await tx<Settings[]>`select is_mixed, mixed_source, always_ask, updated_by
    from public.merchant_settings where merchant_key = ${key}`;
  return row;
}
async function pairsOf(tx: TransactionSql, key: string): Promise<PairRow[]> {
  return tx<PairRow[]>`select id, merchant_key, title_key, category_id, origin, updated_by
    from public.merchant_categories where merchant_key = ${key} order by title_key nulls first`;
}
/** Whole-table images read as the owner. */
async function world(tx: TransactionSql) {
  const [row] = await tx<{ t: unknown; p: unknown; s: unknown }[]>`select
    (select coalesce(jsonb_agg(to_jsonb(t) order by t.id), '[]') from public.transactions t) as t,
    (select coalesce(jsonb_agg(to_jsonb(p) order by p.id), '[]') from public.merchant_categories p) as p,
    (select coalesce(jsonb_agg(to_jsonb(s) order by s.merchant_key), '[]') from public.merchant_settings s) as s`;
  return row!;
}
async function logWatermark(tx: TransactionSql): Promise<string> {
  const [row] = await tx<{ id: string }[]>`select coalesce(max(id), 0)::text as id from public.activity_log`;
  return row!.id;
}
async function logsSince(tx: TransactionSql, watermark: string): Promise<Log[]> {
  return tx<Log[]>`select id::text, actor, entity, entity_id, action, field, source
    from public.activity_log where id > ${watermark}::bigint order by id`;
}
/** A transaction at `key`. Invented values only. */
async function txn(tx: TransactionSql, h: Household, key: string, opts: {
  source?: "counterparty" | "description"; title?: string; categoryId?: string | null; date?: string;
} = {}): Promise<string> {
  const [row] = await tx<{ id: string }[]>`insert into public.transactions
    (account_id, entry_reference, booking_date, transaction_date_resolved, status, amount_minor, currency,
     direction, raw_payload_id, merchant_key, merchant_display, merchant_source, description_raw, category_id,
     category_source)
    values (${h.accountId}, ${`wymyslony-${crypto.randomUUID()}`}, ${opts.date ?? "2026-03-03"},
      ${opts.date ?? "2026-03-03"}, 'BOOK', 4321, 'PLN', 'DBIT', ${h.rawPayloadId}, ${key}, 'Wymyslony odbiorca',
      ${opts.source ?? "counterparty"}, ${opts.title ?? "Wymyslony tytul 1"}, ${opts.categoryId ?? null},
      ${opts.categoryId ? "import" : null})
    returning id`;
  return row!.id;
}

/** The next sync's decision for some arrivals, fed from the database's current rows (as owner). */
async function nextSync(tx: TransactionSql, arrivals: ArrivedTransaction[]): Promise<Map<string, string>> {
  const keys = [...new Set(arrivals.map((a) => a.merchantKey).filter((k): k is string => k !== null))];
  const settings = await tx<{ merchant_key: string; is_mixed: boolean; always_ask: boolean }[]>`
    select merchant_key, is_mixed, always_ask from public.merchant_settings where merchant_key in ${tx(keys)}`;
  const pairs = await tx<{ merchant_key: string; title_key: string | null; category_id: string }[]>`
    select merchant_key, title_key, category_id from public.merchant_categories where merchant_key in ${tx(keys)}`;
  const plan = planMerchantCategories(arrivals,
    settings.map((s) => ({ merchantKey: s.merchant_key, isMixed: s.is_mixed, alwaysAsk: s.always_ask })),
    pairs.map((p) => ({ merchantKey: p.merchant_key, titleKey: p.title_key, categoryId: p.category_id })));
  const out = new Map<string, string>();
  for (const a of plan) for (const id of a.transactionIds) out.set(id, a.categoryId);
  return out;
}
const arrival = (key: string, title: string, source: "counterparty" | "description" = "counterparty"): ArrivedTransaction =>
  ({ id: crypto.randomUUID(), merchantKey: key, merchantSource: source, descriptionRaw: title });

/** Job 1's real pick path under the CURRENT role (must be the member): reads, plans, calls. */
async function pickAsMember(tx: TransactionSql, transactionId: string, categoryId: string, remember: boolean) {
  const [t] = await tx<{ id: string; origin: "bank" | "manual"; merchant_key: string; merchant_source: "counterparty" | "description" | null;
    description_raw: string | null; category_id: string | null; category_source: string | null; }[]>`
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
      descriptionRaw: t!.description_raw, currentCategoryId: t!.category_id,
      currentCategorySource: t!.category_source as never }],
    merchants: [memory],
  });
  await tx`select public.pick_category(${tx.json(JSON.parse(JSON.stringify(plan.writes)))}::jsonb)`;
  return plan.writes;
}

// ---------------------------------------------------------------------------
// §6 — the widened check
// ---------------------------------------------------------------------------

describe("§6: merchant_settings accepts exactly one new combination", () => {
  it("accepts is_mixed = false with mixed_source = 'user' ('a person said no')", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const r = await attempt(tx, (sp) => sp`insert into public.merchant_settings (merchant_key, is_mixed, mixed_source)
        values (${`WYMYSLONY NIE ${u()}`}, false, 'user')`);
      expect(r.refused, r.message ?? "").toBe(false);
    });
  });

  it("still refuses is_mixed = false with import or automatic, and is_mixed = true with no source", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      for (const [mixed, source] of [[false, "import"], [false, "automatic"], [true, null]] as const) {
        const r = await attempt(tx, (sp) => sp`insert into public.merchant_settings (merchant_key, is_mixed, mixed_source)
          values (${`WYMYSLONY ZLY ${u()}`}, ${mixed}, ${source})`);
        expect(r.refused, `is_mixed=${mixed}, mixed_source=${source}`).toBe(true);
        expect(r.code).toBe("23514");
      }
      // ...and by UPDATE, not only INSERT.
      const key = `WYMYSLONY UPD ${u()}`;
      await settingsRow(tx, key, true, "import");
      for (const [mixed, source] of [[false, "import"], [false, "automatic"], [true, null]] as const) {
        const r = await attempt(tx, (sp) => sp`update public.merchant_settings set is_mixed = ${mixed}, mixed_source = ${source}
          where merchant_key = ${key}`);
        expect(r.refused, `update to is_mixed=${mixed}, mixed_source=${source}`).toBe(true);
      }
    });
  });

  it("keeps every combination the old rule accepted", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      for (const [mixed, source] of [[true, "import"], [true, "automatic"], [true, "user"], [false, null]] as const) {
        const r = await attempt(tx, (sp) => sp`insert into public.merchant_settings (merchant_key, is_mixed, mixed_source)
          values (${`WYMYSLONY OK ${u()}`}, ${mixed}, ${source})`);
        expect(r.refused, `is_mixed=${mixed}, mixed_source=${source}: ${r.message}`).toBe(false);
      }
    });
  });
});

// ---------------------------------------------------------------------------
// §7 — security invoker, privileges, non-member / aal1 / anon
// ---------------------------------------------------------------------------

describe("§7: security invoker, authenticated only", () => {
  it("all five RPCs exist, are security invoker, and only authenticated (not public, not anon) may execute", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      for (const sig of FIVE) {
        const [row] = await tx<{ definer: boolean; anon: boolean; auth: boolean; pub: boolean }[]>`
          select p.prosecdef as definer,
                 has_function_privilege('anon', p.oid, 'execute') as anon,
                 has_function_privilege('authenticated', p.oid, 'execute') as auth,
                 exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                         where a.grantee = 0 and a.privilege_type = 'EXECUTE') as pub
          from pg_proc p where p.oid = ${`public.${sig}`}::regprocedure`;
        expect(row, sig).toBeDefined();
        expect(row, sig).toEqual({ definer: false, anon: false, auth: true, pub: false });
      }
    });
  });

  it("anon is refused execution of every RPC (insufficient privilege) and nothing changes", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const key = `WYMYSLONY ANON ${u()}`;
      const before = await world(tx);
      await become(tx, "anon", null);
      const calls = [
        (sp: TransactionSql) => sp`select public.set_pair_category(${h.merchantCategoryId}::uuid, ${h.categoryId}::uuid)`,
        (sp: TransactionSql) => sp`select public.delete_pair(${h.merchantCategoryId}::uuid)`,
        (sp: TransactionSql) => sp`select public.set_always_ask(${key}, true)`,
        (sp: TransactionSql) => sp`select public.set_mixed(${key}, true)`,
        (sp: TransactionSql) => sp`select public.forget_merchant_settings(${key})`,
      ];
      for (const call of calls) {
        const r = await attempt(tx, call);
        expect(r.refused).toBe(true);
        expect(r.code).toBe("42501");
      }
      await becomeOwner(tx);
      expect(await world(tx)).toEqual(before);
    });
  });

  for (const who of ["non-member at aal2", "member at aal1"] as const) {
    it(`a ${who} changes nothing through any of the five RPCs`, async () => {
      await inRolledBackTransaction(sql, async (tx) => {
        const h = await seedHousehold(tx);
        const other = await cat(tx);
        const keyAsk = `WYMYSLONY OBCY ASK ${u()}`;
        const keyMixed = `WYMYSLONY OBCY MIX ${u()}`;
        await settingsRow(tx, keyMixed, true, "import", true);
        const before = await world(tx);
        const mark = await logWatermark(tx);
        if (who === "non-member at aal2") await become(tx, "authenticated", h.outsiderId, "aal2");
        else await become(tx, "authenticated", h.memberId, "aal1");
        const calls = [
          (sp: TransactionSql) => sp`select public.set_pair_category(${h.merchantCategoryId}::uuid, ${other}::uuid)`,
          (sp: TransactionSql) => sp`select public.delete_pair(${h.merchantCategoryId}::uuid)`,
          (sp: TransactionSql) => sp`select public.set_always_ask(${keyAsk}, true)`,
          (sp: TransactionSql) => sp`select public.set_always_ask(${keyMixed}, false)`,
          (sp: TransactionSql) => sp`select public.set_mixed(${keyAsk}, true)`,
          (sp: TransactionSql) => sp`select public.set_mixed(${keyMixed}, false)`,
          (sp: TransactionSql) => sp`select public.forget_merchant_settings(${keyMixed})`,
        ];
        for (const call of calls) await attempt(tx, call);
        await becomeOwner(tx);
        expect(await world(tx)).toEqual(before);
        expect(await logsSince(tx, mark)).toEqual([]);
      });
    });
  }
});

// ---------------------------------------------------------------------------
// AC10 — set_pair_category
// ---------------------------------------------------------------------------

describe("AC10: changing a pair's category", () => {
  it("the pair points at the new category, origin user, updated_by the member, and no transaction changes", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const target = await cat(tx);
      const key = `WYMYSLONY AC10 ${u()}`;
      const pairId = await pairOf(tx, key, h.categoryId, null, "import");
      // Transactions at that merchant: categorised from the pair, by hand, and not at all.
      await txn(tx, h, key, { categoryId: h.categoryId });
      await txn(tx, h, key, { categoryId: h.categoryId, source: "description" });
      await txn(tx, h, key, { categoryId: null });
      const before = await world(tx);
      await become(tx, "authenticated", h.memberId);
      await tx`select public.set_pair_category(${pairId}::uuid, ${target}::uuid)`;
      await becomeOwner(tx);
      const [p] = await tx<PairRow[]>`select id, merchant_key, title_key, category_id, origin, updated_by
        from public.merchant_categories where id = ${pairId}`;
      expect(p).toMatchObject({ category_id: target, origin: "user", updated_by: h.memberId, title_key: null });
      expect((await world(tx)).t).toEqual(before.t);
    });
  });

  it("works on a title pair too, and the next sync uses the new category", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const target = await cat(tx);
      const key = `WYMYSLONY AC10T ${u()}`;
      await settingsRow(tx, key, true, "import");
      const titled = await pairOf(tx, key, h.categoryId, "WYMYSLONY CZYNSZ #");
      await become(tx, "authenticated", h.memberId);
      await tx`select public.set_pair_category(${titled}::uuid, ${target}::uuid)`;
      await becomeOwner(tx);
      const a = arrival(key, "Wymyslony czynsz 77");
      expect((await nextSync(tx, [a])).get(a.id)).toBe(target);
    });
  });

  it("refuses an inactive or a missing target category, and a missing pair, changing nothing", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const inactive = await cat(tx, { active: false });
      const before = await world(tx);
      await become(tx, "authenticated", h.memberId);
      const toInactive = await attempt(tx, (sp) => sp`select public.set_pair_category(${h.merchantCategoryId}::uuid, ${inactive}::uuid)`);
      const toMissing = await attempt(tx, (sp) => sp`select public.set_pair_category(${h.merchantCategoryId}::uuid, ${crypto.randomUUID()}::uuid)`);
      const noPair = await attempt(tx, (sp) => sp`select public.set_pair_category(${crypto.randomUUID()}::uuid, ${h.categoryId}::uuid)`);
      const nullCat = await attempt(tx, (sp) => sp`select public.set_pair_category(${h.merchantCategoryId}::uuid, null::uuid)`);
      expect([toInactive.refused, toMissing.refused, noPair.refused, nullCat.refused]).toEqual([true, true, true, true]);
      expect([toInactive.code, toMissing.code, noPair.code]).toEqual(["FH008", "FH008", "FH007"]);
      await becomeOwner(tx);
      expect(await world(tx)).toEqual(before);
    });
  });
});

// ---------------------------------------------------------------------------
// AC14 — delete_pair
// ---------------------------------------------------------------------------

describe("AC14: removing a pair", () => {
  it("the pair is gone and the next sync does not categorise from it", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const key = `WYMYSLONY AC14 ${u()}`;
      const pairId = await pairOf(tx, key, h.categoryId);
      const control = arrival(key, "Wymyslony zakup 1", "description");
      expect((await nextSync(tx, [control])).get(control.id), "control: the pair is used before removal").toBe(h.categoryId);
      await become(tx, "authenticated", h.memberId);
      await tx`select public.delete_pair(${pairId}::uuid)`;
      await becomeOwner(tx);
      expect(await pairsOf(tx, key)).toEqual([]);
      const card = arrival(key, "Wymyslony zakup 2", "description");
      const transfer = arrival(key, "Wymyslony przelew 3");
      const next = await nextSync(tx, [card, transfer]);
      expect(next.has(card.id)).toBe(false);
      expect(next.has(transfer.id)).toBe(false);
    });
  });

  it("removing a title pair at a mixed merchant: that title is asked, not answered from the plain pair", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const other = await cat(tx);
      const key = `WYMYSLONY AC14T ${u()}`;
      await settingsRow(tx, key, true, "user");
      await pairOf(tx, key, h.categoryId);
      const titled = await pairOf(tx, key, other, "WYMYSLONY ABONAMENT #");
      await become(tx, "authenticated", h.memberId);
      await tx`select public.delete_pair(${titled}::uuid)`;
      await becomeOwner(tx);
      const a = arrival(key, "Wymyslony abonament 12");
      expect((await nextSync(tx, [a])).has(a.id)).toBe(false);
    });
  });

  it("refuses a missing pair (FH007) and no transaction changes on a delete", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const key = `WYMYSLONY AC14N ${u()}`;
      const pairId = await pairOf(tx, key, h.categoryId);
      await txn(tx, h, key, { categoryId: h.categoryId });
      const before = await world(tx);
      await become(tx, "authenticated", h.memberId);
      const missing = await attempt(tx, (sp) => sp`select public.delete_pair(${crypto.randomUUID()}::uuid)`);
      expect(missing).toMatchObject({ refused: true, code: "FH007" });
      await tx`select public.delete_pair(${pairId}::uuid)`;
      const twice = await attempt(tx, (sp) => sp`select public.delete_pair(${pairId}::uuid)`);
      expect(twice).toMatchObject({ refused: true, code: "FH007" });
      await becomeOwner(tx);
      expect((await world(tx)).t).toEqual(before.t);
    });
  });
});

// ---------------------------------------------------------------------------
// AC11 — set_always_ask
// ---------------------------------------------------------------------------

describe("AC11 at the database: Zawsze pytaj", () => {
  it("on sets the flag the sync reads, so a merchant with a pair is left uncategorised; off restores the pair's use", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const key = `WYMYSLONY AC11 ${u()}`;
      await pairOf(tx, key, h.categoryId);
      await become(tx, "authenticated", h.memberId);
      await tx`select public.set_always_ask(${key}, true)`;
      await becomeOwner(tx);
      expect(await settingsOf(tx, key)).toMatchObject({ always_ask: true, is_mixed: false });
      const a = arrival(key, "Wymyslony zakup", "description");
      expect((await nextSync(tx, [a])).has(a.id)).toBe(false);
      await become(tx, "authenticated", h.memberId);
      await tx`select public.set_always_ask(${key}, false)`;
      await becomeOwner(tx);
      const s = await settingsOf(tx, key);
      expect(s === undefined || s.always_ask === false).toBe(true);
      const b = arrival(key, "Wymyslony zakup 2", "description");
      expect((await nextSync(tx, [b])).get(b.id)).toBe(h.categoryId);
    });
  });

  it("on/off leaves the mixed flag and a 'no' alone; off with no row creates nothing", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const mixed = `WYMYSLONY AC11M ${u()}`;
      const no = `WYMYSLONY AC11N ${u()}`;
      const none = `WYMYSLONY AC11X ${u()}`;
      await settingsRow(tx, mixed, true, "automatic");
      await settingsRow(tx, no, false, "user");
      await become(tx, "authenticated", h.memberId);
      for (const k of [mixed, no]) {
        await tx`select public.set_always_ask(${k}, true)`;
        await tx`select public.set_always_ask(${k}, false)`;
      }
      await tx`select public.set_always_ask(${none}, false)`;
      await becomeOwner(tx);
      expect(await settingsOf(tx, mixed)).toMatchObject({ is_mixed: true, mixed_source: "automatic", always_ask: false });
      expect(await settingsOf(tx, no)).toMatchObject({ is_mixed: false, mixed_source: "user", always_ask: false });
      expect(await settingsOf(tx, none)).toBeUndefined();
    });
  });
});

// ---------------------------------------------------------------------------
// AC12 at the database — set_mixed(on)
// ---------------------------------------------------------------------------

describe("AC12 at the database: Rozróżniaj po tytule on", () => {
  it("with a seed: mixed with source user, and the seed title pair exists for the plain pair's category", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const key = `WYMYSLONY AC12 ${u()}`;
      await pairOf(tx, key, h.categoryId);
      await become(tx, "authenticated", h.memberId);
      await tx`select public.set_mixed(${key}, true, ${"WYMYSLONY CZYNSZ #"}, ${h.categoryId}::uuid)`;
      await becomeOwner(tx);
      expect(await settingsOf(tx, key)).toMatchObject({ is_mixed: true, mixed_source: "user" });
      const pairs = await pairsOf(tx, key);
      expect(pairs.map((p) => [p.title_key, p.category_id])).toEqual([
        [null, h.categoryId], ["WYMYSLONY CZYNSZ #", h.categoryId],
      ]);
      expect(pairs[1]).toMatchObject({ origin: "user", updated_by: h.memberId });
      // "so the next sync keeps categorising that title" — and only that title.
      const same = arrival(key, "Wymyslony czynsz 2026");
      const unseen = arrival(key, "Wymyslona inna platnosc");
      const next = await nextSync(tx, [same, unseen]);
      expect(next.get(same.id)).toBe(h.categoryId);
      expect(next.has(unseen.id)).toBe(false);
    });
  });

  it("without a seed (§8): mixed with source user, no title pair", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const key = `WYMYSLONY AC12N ${u()}`;
      await become(tx, "authenticated", h.memberId);
      await tx`select public.set_mixed(${key}, true)`;
      await becomeOwner(tx);
      expect(await settingsOf(tx, key)).toMatchObject({ is_mixed: true, mixed_source: "user", always_ask: false });
      expect(await pairsOf(tx, key)).toEqual([]);
    });
  });

  it("a seed over an existing import title pair replaces it with the member's (origin user)", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const other = await cat(tx);
      const key = `WYMYSLONY AC12R ${u()}`;
      await pairOf(tx, key, h.categoryId);
      await pairOf(tx, key, other, "WYMYSLONY RATA #", "import");
      await become(tx, "authenticated", h.memberId);
      await tx`select public.set_mixed(${key}, true, ${"WYMYSLONY RATA #"}, ${h.categoryId}::uuid)`;
      await becomeOwner(tx);
      const titled = (await pairsOf(tx, key)).find((p) => p.title_key === "WYMYSLONY RATA #");
      expect(titled).toMatchObject({ category_id: h.categoryId, origin: "user" });
    });
  });

  it("is one transaction: a seed whose category does not exist leaves the merchant unmixed", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const key = `WYMYSLONY AC12A ${u()}`;
      await pairOf(tx, key, h.categoryId);
      const before = await world(tx);
      await become(tx, "authenticated", h.memberId);
      const r = await attempt(tx, (sp) => sp`select public.set_mixed(${key}, true, ${"WYMYSLONY X #"}, ${crypto.randomUUID()}::uuid)`);
      expect(r.refused).toBe(true);
      await becomeOwner(tx);
      expect(await world(tx)).toEqual(before);
    });
  });

  it("ADVERSARIAL (reported, not an AC): on over an already-mixed merchant with a seed", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const key = `WYMYSLONY AC12E ${u()}`;
      await pairOf(tx, key, h.categoryId);
      await settingsRow(tx, key, true, "import");
      await become(tx, "authenticated", h.memberId);
      await tx`select public.set_mixed(${key}, true, ${"WYMYSLONY EARLY #"}, ${h.categoryId}::uuid)`;
      await becomeOwner(tx);
      // Still mixed, which is what AC12 demands of the end state.
      expect((await settingsOf(tx, key))?.is_mixed).toBe(true);
      // Observed and reported: source unchanged and the seed is NOT written.
      const observed = { source: (await settingsOf(tx, key))?.mixed_source, titlePairs: (await pairsOf(tx, key)).filter((p) => p.title_key !== null).length };
      expect(observed).toEqual({ source: "import", titlePairs: 0 });
    });
  });

  // Round 2 (/cto's F5, now a rule): "set_mixed(on) with a seed refuses an inactive or missing seed
  // category (FH008)". Round 1 pinned the old acceptance here; rewritten to the rule.
  it("F5: a seed naming an inactive or a missing category is refused with FH008 and changes nothing", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const inactive = await cat(tx, { active: false });
      const plainKey = `WYMYSLONY F5 PLAIN ${u()}`;
      const noKey = `WYMYSLONY F5 NIE ${u()}`;
      const freshKey = `WYMYSLONY F5 NOWY ${u()}`;
      await pairOf(tx, plainKey, h.categoryId);
      await pairOf(tx, noKey, h.categoryId);
      await settingsRow(tx, noKey, false, "user", true);
      const before = await world(tx);
      const mark = await logWatermark(tx);
      await become(tx, "authenticated", h.memberId);
      for (const key of [plainKey, noKey, freshKey]) {
        for (const seedCategory of [inactive, crypto.randomUUID()]) {
          const r = await attempt(tx, (sp) => sp`select public.set_mixed(${key}, true, ${"WYMYSLONY NIEAKTYWNA #"}, ${seedCategory}::uuid)`);
          expect(r, `${key} / ${seedCategory === inactive ? "inactive" : "missing"}`).toMatchObject({ refused: true, code: "FH008" });
        }
      }
      await becomeOwner(tx);
      // The whole call is refused: the merchant is not made mixed either, a "no" stays a "no".
      expect(await world(tx)).toEqual(before);
      expect(await logsSince(tx, mark)).toEqual([]);
    });
  });

  it("F5 control: the same call with an active seed category is accepted (the refusal is about the category)", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const active = await cat(tx);
      const key = `WYMYSLONY F5 OK ${u()}`;
      await pairOf(tx, key, h.categoryId);
      await become(tx, "authenticated", h.memberId);
      await tx`select public.set_mixed(${key}, true, ${"WYMYSLONY NIEAKTYWNA #"}, ${active}::uuid)`;
      await becomeOwner(tx);
      expect(await settingsOf(tx, key)).toMatchObject({ is_mixed: true, mixed_source: "user" });
      expect((await pairsOf(tx, key)).find((p) => p.title_key === "WYMYSLONY NIEAKTYWNA #")).toMatchObject({ category_id: active });
    });
  });

  it("F5: even at an already-mixed merchant, an inactive or missing seed category is refused with FH008", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const inactive = await cat(tx, { active: false });
      const key = `WYMYSLONY F5 MIX ${u()}`;
      await pairOf(tx, key, h.categoryId);
      await settingsRow(tx, key, true, "automatic");
      const before = await world(tx);
      await become(tx, "authenticated", h.memberId);
      const outcomes = [];
      for (const category of [inactive, crypto.randomUUID()]) {
        const r = await attempt(tx, (sp) => sp`select public.set_mixed(${key}, true, ${"WYMYSLONY NIEAKTYWNA #"}, ${category}::uuid)`);
        outcomes.push({ category: category === inactive ? "inactive" : "missing", refused: r.refused, code: r.code });
      }
      await becomeOwner(tx);
      expect(await world(tx)).toEqual(before);
      expect(outcomes).toEqual([
        { category: "inactive", refused: true, code: "FH008" },
        { category: "missing", refused: true, code: "FH008" },
      ]);
    });
  });
});

// ---------------------------------------------------------------------------
// FH009 / FH010
// ---------------------------------------------------------------------------

describe("FH009 / FH010: malformed input changes nothing", () => {
  const keyCase = (label: string, keys: (string | null)[]) => it(label, async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const before = await world(tx);
      await become(tx, "authenticated", h.memberId);
      for (const k of keys) {
        for (const call of [
          (sp: TransactionSql) => sp`select public.set_always_ask(${k}::text, true)`,
          (sp: TransactionSql) => sp`select public.set_mixed(${k}::text, true)`,
          (sp: TransactionSql) => sp`select public.set_mixed(${k}::text, false)`,
          (sp: TransactionSql) => sp`select public.forget_merchant_settings(${k}::text)`,
        ]) {
          const r = await attempt(tx, call);
          expect(r, JSON.stringify(k)).toMatchObject({ refused: true, code: "FH010" });
        }
      }
      await becomeOwner(tx);
      expect(await world(tx)).toEqual(before);
    });
  });
  keyCase("an empty, space-only or null merchant key is refused with FH010 by every key-taking RPC", ["", "   ", null]);
  // The brief: "Empty or whitespace merchant key (FH010)". A tab, a newline or a no-break space is
  // whitespace; a real merchant key never consists of it (deriveMerchantKey trims all of them).
  keyCase("a merchant key of other whitespace only (tab, newline, no-break space) is refused with FH010", ["\t", "\n", " \t\n ", "\u00a0"]);

  it("a seed title key of other whitespace only (tab, newline) is refused with FH009", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const key = `WYMYSLONY FH009WS ${u()}`;
      const before = await world(tx);
      await become(tx, "authenticated", h.memberId);
      for (const t of ["\t", "\n", " \t ", "\u00a0"]) {
        const r = await attempt(tx, (sp) => sp`select public.set_mixed(${key}, true, ${t}, ${h.categoryId}::uuid)`);
        expect(r, JSON.stringify(t)).toMatchObject({ refused: true, code: "FH009" });
      }
      await becomeOwner(tx);
      expect(await world(tx)).toEqual(before);
    });
  });

  it("a seed with only one of its two parts, an empty title key, or a seed with off is refused with FH009", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const key = `WYMYSLONY FH009 ${u()}`;
      await pairOf(tx, key, h.categoryId);
      const before = await world(tx);
      await become(tx, "authenticated", h.memberId);
      const cases = [
        (sp: TransactionSql) => sp`select public.set_mixed(${key}, true, ${"WYMYSLONY T #"}, null::uuid)`,
        (sp: TransactionSql) => sp`select public.set_mixed(${key}, true, null::text, ${h.categoryId}::uuid)`,
        (sp: TransactionSql) => sp`select public.set_mixed(${key}, true, ${""}, ${h.categoryId}::uuid)`,
        (sp: TransactionSql) => sp`select public.set_mixed(${key}, true, ${"   "}, ${h.categoryId}::uuid)`,
        (sp: TransactionSql) => sp`select public.set_mixed(${key}, false, ${"WYMYSLONY T #"}, ${h.categoryId}::uuid)`,
      ];
      for (const c of cases) expect(await attempt(tx, c)).toMatchObject({ refused: true, code: "FH009" });
      const nullOn = await attempt(tx, (sp) => sp`select public.set_mixed(${key}, null::boolean)`);
      const nullAsk = await attempt(tx, (sp) => sp`select public.set_always_ask(${key}, null::boolean)`);
      expect([nullOn.refused, nullAsk.refused]).toEqual([true, true]);
      await becomeOwner(tx);
      expect(await world(tx)).toEqual(before);
    });
  });
});

// ---------------------------------------------------------------------------
// AC13 — set_mixed(off) and its durability
// ---------------------------------------------------------------------------

describe("AC13: Rozróżniaj po tytule off", () => {
  for (const source of ["import", "automatic", "user"] as const) {
    it(`stops a merchant mixed by '${source}' being mixed; its title pairs stay; the next sync uses the plain pair`, async () => {
      await inRolledBackTransaction(sql, async (tx) => {
        const h = await seedHousehold(tx);
        const other = await cat(tx);
        const key = `WYMYSLONY AC13 ${source} ${u()}`;
        await settingsRow(tx, key, true, source, true);
        await pairOf(tx, key, h.categoryId);
        await pairOf(tx, key, other, "WYMYSLONY OPLATA #", source === "user" ? "user" : "import");
        await pairOf(tx, key, h.categoryId, "WYMYSLONY CZYNSZ #");
        const pairsBefore = await pairsOf(tx, key);
        await become(tx, "authenticated", h.memberId);
        await tx`select public.set_mixed(${key}, false)`;
        await becomeOwner(tx);
        const s = await settingsOf(tx, key);
        expect(s).toMatchObject({ is_mixed: false, mixed_source: "user" });
        // always_ask is not the mixed flag; turning mixing off must not drop it.
        expect(s?.always_ask).toBe(true);
        expect(await pairsOf(tx, key)).toEqual(pairsBefore);
        await tx`update public.merchant_settings set always_ask = false where merchant_key = ${key}`;
        const a = arrival(key, "Wymyslona oplata 5");
        expect((await nextSync(tx, [a])).get(a.id), "not mixed: the plain pair answers").toBe(h.categoryId);
      });
    });
  }

  it("(a) job 1's automatic mixing, driven through the real pick path, does not turn it back on", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const picked = await cat(tx);
      const third = await cat(tx);
      const key = `WYMYSLONY AC13A ${u()}`;
      await pairOf(tx, key, h.categoryId);
      await settingsRow(tx, key, true, "import");
      // A history that would make AC24 fire: an older transfer with the plain pair's category.
      await txn(tx, h, key, { categoryId: h.categoryId, title: "Wymyslony czynsz 1", date: "2026-01-05" });
      const t1 = await txn(tx, h, key, { title: "Wymyslona oplata 9", date: "2026-02-05" });
      const t2 = await txn(tx, h, key, { title: "Wymyslona rata 3", date: "2026-02-06" });
      await become(tx, "authenticated", h.memberId);
      await tx`select public.set_mixed(${key}, false)`;
      // Toggle off then on, both at a category that differs from the plain pair.
      const w1 = await pickAsMember(tx, t1, picked, false);
      const w2 = await pickAsMember(tx, t2, third, true);
      expect([...w1.mixed, ...w2.mixed]).toEqual([]);
      // A hand-made plan asking for automatic mixing outright: the database must still refuse to flip a "no".
      await tx`select public.pick_category(${tx.json({ transactions: [{ transactionId: t1, categoryId: picked, categorySource: "manual" }],
        pairs: [], mixed: [{ merchantKey: key, isMixed: true, mixedSource: "automatic", sourceIds: [t1] }] })}::jsonb)`;
      await becomeOwner(tx);
      expect(await settingsOf(tx, key)).toMatchObject({ is_mixed: false, mixed_source: "user" });
    });
  });

  it("(c) only the member turns it back on: set_mixed(on) after off makes it mixed again, source user", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const key = `WYMYSLONY AC13C ${u()}`;
      await pairOf(tx, key, h.categoryId);
      await settingsRow(tx, key, true, "automatic");
      await become(tx, "authenticated", h.memberId);
      await tx`select public.set_mixed(${key}, false)`;
      await tx`select public.set_mixed(${key}, true, ${"WYMYSLONY ZNOWU #"}, ${h.categoryId}::uuid)`;
      await becomeOwner(tx);
      expect(await settingsOf(tx, key)).toMatchObject({ is_mixed: true, mixed_source: "user" });
      expect((await pairsOf(tx, key)).some((p) => p.title_key === "WYMYSLONY ZNOWU #")).toBe(true);
    });
  });

  it("Zapamiętaj half: after off via the RPC, Zapamiętaj on a transfer replaces the plain pair; the next transfer gets it", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const picked = await cat(tx);
      const key = `WYMYSLONY ZAPAMIETAJ ${u()}`;
      await pairOf(tx, key, h.categoryId);
      const titleBefore = await pairOf(tx, key, h.categoryId, "WYMYSLONY CZYNSZ #");
      await settingsRow(tx, key, true, "import");
      await txn(tx, h, key, { categoryId: h.categoryId, title: "Wymyslony czynsz 1", date: "2026-01-05" });
      const t = await txn(tx, h, key, { title: "Wymyslona oplata 9", date: "2026-02-05" });
      await become(tx, "authenticated", h.memberId);
      await tx`select public.set_mixed(${key}, false)`;
      const writes = await pickAsMember(tx, t, picked, true);
      // The toast says "Zapamiętano" exactly when a pair to the picked category was written (pick.ts).
      expect(writes.pairs.some((p) => p.categoryId === picked)).toBe(true);
      await becomeOwner(tx);
      const pairs = await pairsOf(tx, key);
      expect(pairs.find((p) => p.title_key === null)).toMatchObject({ category_id: picked, origin: "user", updated_by: h.memberId });
      expect(pairs.find((p) => p.id === titleBefore)).toMatchObject({ category_id: h.categoryId });
      expect(pairs.filter((p) => p.title_key !== null)).toHaveLength(1);
      expect(await settingsOf(tx, key)).toMatchObject({ is_mixed: false, mixed_source: "user" });
      // §8: "the next transfer gets the new category" — even one under the old title pair's title.
      const next1 = arrival(key, "Wymyslona zupelnie nowa 4");
      const next2 = arrival(key, "Wymyslony czynsz 2");
      const next = await nextSync(tx, [next1, next2]);
      expect(next.get(next1.id)).toBe(picked);
      expect(next.get(next2.id)).toBe(picked);
    });
  });

  it("off on a merchant with no settings row records the 'no' (it cannot be mixed later by the app)", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const picked = await cat(tx);
      const key = `WYMYSLONY AC13NR ${u()}`;
      await pairOf(tx, key, h.categoryId);
      await txn(tx, h, key, { categoryId: h.categoryId, title: "Wymyslony czynsz 1", date: "2026-01-05" });
      const t = await txn(tx, h, key, { title: "Wymyslona oplata 9", date: "2026-02-05" });
      await become(tx, "authenticated", h.memberId);
      await tx`select public.set_mixed(${key}, false)`;
      await pickAsMember(tx, t, picked, false);
      await becomeOwner(tx);
      expect(await settingsOf(tx, key)).toMatchObject({ is_mixed: false, mixed_source: "user" });
    });
  });
});

// ---------------------------------------------------------------------------
// The un-skipped tests prove what the step owes only if the "no" they use is what set_mixed writes.
// ---------------------------------------------------------------------------

describe("owed: the state the un-skipped tests insert is the state set_mixed(off) produces", () => {
  it("set_mixed(off) yields exactly is_mixed=false, mixed_source='user' with always_ask untouched", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const a = `WYMYSLONY OWED A ${u()}`;
      const b = `WYMYSLONY OWED B ${u()}`;
      await settingsRow(tx, b, true, "import", true);
      await become(tx, "authenticated", h.memberId);
      await tx`select public.set_mixed(${a}, false)`;
      await tx`select public.set_mixed(${b}, false)`;
      await becomeOwner(tx);
      expect(await settingsOf(tx, a)).toMatchObject({ is_mixed: false, mixed_source: "user", always_ask: false });
      expect(await settingsOf(tx, b)).toMatchObject({ is_mixed: false, mixed_source: "user", always_ask: true });
    });
  });
});

// ---------------------------------------------------------------------------
// §4.2 "Usuń z pamięci" on a settings-only row — forget_merchant_settings
// ---------------------------------------------------------------------------

describe("§4.2: forget_merchant_settings clears always_ask and is_mixed", () => {
  it("always-ask only: cleared (the sync answers from a pair again)", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const key = `WYMYSLONY FORGET ASK ${u()}`;
      await settingsRow(tx, key, false, null, true);
      await become(tx, "authenticated", h.memberId);
      await tx`select public.forget_merchant_settings(${key})`;
      await becomeOwner(tx);
      const s = await settingsOf(tx, key);
      expect(s === undefined || (!s.always_ask && !s.is_mixed)).toBe(true);
    });
  });

  for (const source of ["import", "automatic", "user"] as const) {
    it(`mixed by ${source} (plus always-ask): cleared; title pairs are not touched`, async () => {
      await inRolledBackTransaction(sql, async (tx) => {
        const h = await seedHousehold(tx);
        const key = `WYMYSLONY FORGET MIX ${source} ${u()}`;
        await settingsRow(tx, key, true, source, true);
        await pairOf(tx, key, h.categoryId, "WYMYSLONY TYTUL #");
        const pairsBefore = await pairsOf(tx, key);
        await become(tx, "authenticated", h.memberId);
        await tx`select public.forget_merchant_settings(${key})`;
        await becomeOwner(tx);
        const s = await settingsOf(tx, key);
        expect(s === undefined || (!s.always_ask && !s.is_mixed)).toBe(true);
        expect(await pairsOf(tx, key)).toEqual(pairsBefore);
      });
    });
  }

  // Round 2: the owner's call of 2026-10-03 (spec §4.2, AC16) — "Usuń z pamięci" also forgets a
  // member's "no": nothing about the merchant is remembered. Round 1 pinned the old behaviour here;
  // rewritten to the rule.
  it("the owner's rule: a 'no', and a 'no' with always-ask, are forgotten — no always_ask, is_mixed or 'no' left", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const no = `WYMYSLONY FORGET NO ${u()}`;
      const noAsk = `WYMYSLONY FORGET NOASK ${u()}`;
      await settingsRow(tx, no, false, "user");
      await settingsRow(tx, noAsk, false, "user", true);
      await become(tx, "authenticated", h.memberId);
      await tx`select public.forget_merchant_settings(${no})`;
      await tx`select public.forget_merchant_settings(${noAsk})`;
      await becomeOwner(tx);
      for (const key of [no, noAsk]) {
        const s = await settingsOf(tx, key);
        expect(s, `${key}: a settings-only row must leave the list`).toBeUndefined();
      }
    });
  });

  it("AC16: after forgetting a member's 'no', the next pick may mix the merchant automatically again", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const chosen = await cat(tx);
      const key = `WYMYSLONY FORGET AGAIN ${u()}`;
      await pairOf(tx, key, h.categoryId);
      await txn(tx, h, key, { categoryId: h.categoryId, title: "Wymyslony czynsz 1", date: "2026-01-05" });
      const picked = await txn(tx, h, key, { title: "Wymyslona oplata 9", date: "2026-02-05" });
      await become(tx, "authenticated", h.memberId);
      await tx`select public.set_mixed(${key}, false)`;
      await tx`select public.forget_merchant_settings(${key})`;
      await becomeOwner(tx);
      expect(await settingsOf(tx, key)).toBeUndefined();
      await become(tx, "authenticated", h.memberId);
      await pickAsMember(tx, picked, chosen, false);
      await becomeOwner(tx);
      expect(await settingsOf(tx, key)).toMatchObject({ is_mixed: true, mixed_source: "automatic" });
    });
  });

  it("no row: a no-op that creates nothing and logs nothing", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const key = `WYMYSLONY FORGET NONE ${u()}`;
      const mark = await logWatermark(tx);
      await become(tx, "authenticated", h.memberId);
      await tx`select public.forget_merchant_settings(${key})`;
      await becomeOwner(tx);
      expect(await settingsOf(tx, key)).toBeUndefined();
      expect(await logsSince(tx, mark)).toEqual([]);
    });
  });
});

// ---------------------------------------------------------------------------
// AC15 — every write is logged, member as actor, source manual
// ---------------------------------------------------------------------------

describe("AC15: every write through these RPCs is logged as the member's, source manual", () => {
  it("covers set_pair_category, delete_pair (of an import pair), set_always_ask on/off, set_mixed on (with seed)/off, forget", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const target = await cat(tx);
      const k1 = `WYMYSLONY LOG A ${u()}`;
      const k2 = `WYMYSLONY LOG B ${u()}`;
      const k3 = `WYMYSLONY LOG C ${u()}`;
      const kImp = `WYMYSLONY LOG IMP ${u()}`;
      const p1 = await pairOf(tx, k1, h.categoryId, null, "import");
      const p2 = await pairOf(tx, k2, h.categoryId, null, "import");
      await pairOf(tx, k3, h.categoryId, null, "import");
      await settingsRow(tx, kImp, true, "import", true);

      const steps: [string, (t: TransactionSql) => Promise<unknown>, string[]][] = [
        ["set_pair_category", (t) => t`select public.set_pair_category(${p1}::uuid, ${target}::uuid)`, ["merchant_category"]],
        ["delete_pair(import)", (t) => t`select public.delete_pair(${p2}::uuid)`, ["merchant_category"]],
        ["set_always_ask on (new row)", (t) => t`select public.set_always_ask(${k1}, true)`, ["merchant_setting"]],
        ["set_always_ask off", (t) => t`select public.set_always_ask(${k1}, false)`, ["merchant_setting"]],
        ["set_mixed on + seed", (t) => t`select public.set_mixed(${k3}, true, ${"WYMYSLONY LOG #"}, ${h.categoryId}::uuid)`, ["merchant_setting", "merchant_category"]],
        ["set_mixed off", (t) => t`select public.set_mixed(${k3}, false)`, ["merchant_setting"]],
        ["set_mixed off over import-mixed", (t) => t`select public.set_mixed(${kImp}, false)`, ["merchant_setting"]],
        ["forget (always-ask + no)", (t) => t`select public.forget_merchant_settings(${kImp})`, ["merchant_setting"]],
        ["set_mixed on over a no", (t) => t`select public.set_mixed(${kImp}, true)`, ["merchant_setting"]],
        ["forget a user-mixed row", (t) => t`select public.forget_merchant_settings(${kImp})`, ["merchant_setting"]],
      ];
      for (const [name, call, entities] of steps) {
        await becomeOwner(tx);
        const mark = await logWatermark(tx);
        const before = await world(tx);
        await become(tx, "authenticated", h.memberId);
        await call(tx);
        await becomeOwner(tx);
        const after = await world(tx);
        const logs = await logsSince(tx, mark);
        const changed = JSON.stringify(after) !== JSON.stringify(before);
        if (changed) expect(logs.length, `${name}: a change with no log entry`).toBeGreaterThan(0);
        for (const e of entities) expect(logs.some((l) => l.entity === e), `${name}: no ${e} entry`).toBe(true);
        for (const l of logs) {
          expect({ step: name, actor: l.actor, source: l.source }).toEqual({ step: name, actor: h.memberId, source: "manual" });
        }
      }
    });
  });

  it("§8: two members toggling one merchant — last write wins, both logged under their own names", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const second = await createUser(tx, "drugi-czlonek");
      await provision(tx, second);
      const key = `WYMYSLONY DWOJE ${u()}`;
      const pairId = await pairOf(tx, key, h.categoryId);
      const a = await cat(tx);
      const b = await cat(tx);
      const mark = await logWatermark(tx);
      await become(tx, "authenticated", h.memberId);
      await tx`select public.set_mixed(${key}, true)`;
      await tx`select public.set_pair_category(${pairId}::uuid, ${a}::uuid)`;
      await become(tx, "authenticated", second);
      await tx`select public.set_mixed(${key}, false)`;
      await tx`select public.set_pair_category(${pairId}::uuid, ${b}::uuid)`;
      await becomeOwner(tx);
      expect(await settingsOf(tx, key)).toMatchObject({ is_mixed: false, mixed_source: "user", updated_by: second });
      expect((await pairsOf(tx, key))[0]).toMatchObject({ category_id: b, updated_by: second });
      const logs = await logsSince(tx, mark);
      const actorsFor = (entity: string) => [...new Set(logs.filter((l) => l.entity === entity).map((l) => l.actor))];
      expect(actorsFor("merchant_setting")).toEqual([h.memberId, second]);
      expect(actorsFor("merchant_category")).toEqual([h.memberId, second]);
      for (const l of logs) expect(l.source).toBe("manual");
    });
  });
});
