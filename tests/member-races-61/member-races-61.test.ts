/** #61: independent race checks from D2–D4. Every fixture value is invented. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql, TransactionSql } from "postgres";
import {
  attempt, become, connect, createUser, insertAccount, insertCategory,
  insertConnection, insertRawPayload, insertTransaction, provision,
} from "../rls/support.ts";

let owner: Sql;
beforeAll(async () => { owner = await connect(); }, 30_000);
afterAll(async () => { if (owner) await owner.end({ timeout: 5 }); });

type Fixture = { a: string; b: string; connection: string; account: string; raw: string;
  transaction: string; first: string; second: string; key: string };

async function fixture(): Promise<Fixture> {
  return owner.begin(async tx => {
    const a = await createUser(tx, "race-member-a");
    const b = await createUser(tx, "race-member-b");
    await provision(tx, a); await provision(tx, b);
    const connection = await insertConnection(tx);
    const account = await insertAccount(tx, connection);
    const raw = await insertRawPayload(tx, connection);
    const transaction = await insertTransaction(tx, account, raw);
    const first = await insertCategory(tx);
    const second = await insertCategory(tx);
    return { a, b, connection, account, raw, transaction, first, second,
      key: `INVENTED RACE ${crypto.randomUUID()}` };
  });
}

async function cleanup(f: Fixture) {
  await owner.begin(async tx => {
    await tx`delete from public.member_seen where user_id in (${f.a}, ${f.b})`;
    await tx`delete from public.merchant_categories where merchant_key = ${f.key}`;
    await tx`delete from public.merchant_settings where merchant_key = ${f.key}`;
    await tx`delete from public.transactions where id = ${f.transaction}`;
    await tx`delete from public.raw_payloads where id = ${f.raw}`;
    await tx`delete from public.accounts where id = ${f.account}`;
    await tx`delete from public.bank_connections where id = ${f.connection}`;
    await tx`delete from public.categories where id in (${f.first}, ${f.second})`;
    await tx`delete from public.activity_log where actor in (${f.a}, ${f.b})
      or entity_id in (${f.transaction}, ${f.first}, ${f.second})
      or old_value ->> 'merchant_key' = ${f.key}
      or new_value ->> 'merchant_key' = ${f.key}`;
    await tx`delete from public.household_members where user_id in (${f.a}, ${f.b})`;
    await tx`delete from auth.users where id in (${f.a}, ${f.b})`;
  });
}

async function withFixture(body: (f: Fixture, a: Sql, b: Sql) => Promise<void>) {
  const f = await fixture();
  const a = await connect(), b = await connect();
  try { await body(f, a, b); }
  finally { await a.end({ timeout: 5 }); await b.end({ timeout: 5 }); await cleanup(f); }
}

function plan(f: Fixture, rowCategory: string, pairCategory = rowCategory) {
  return { transactions: [{ transactionId: f.transaction, categoryId: rowCategory, categorySource: "manual" }],
    pairs: [{ merchantKey: f.key, titleKey: null, categoryId: pairCategory, origin: "user", sourceIds: [f.transaction] }], mixed: [] };
}
async function pick(tx: TransactionSql, f: Fixture, rowCategory: string, pairCategory = rowCategory) {
  const [r] = await tx<{ prior: unknown }[]>`select public.pick_category(${tx.json(plan(f, rowCategory, pairCategory))}::jsonb) as prior`;
  return (r!.prior as { prior: unknown }).prior;
}
async function pair(f: Fixture) {
  const [r] = await owner<{ category_id: string; origin: string; updated_by: string }[]>`
    select category_id, origin, updated_by from public.merchant_categories where merchant_key = ${f.key}`;
  return r;
}
async function row(f: Fixture) {
  const [r] = await owner<{ category_id: string | null; category_source: string | null }[]>`
    select category_id, category_source from public.transactions where id = ${f.transaction}`;
  return r!;
}
function delay(ms: number) { return new Promise(resolve => setTimeout(resolve, ms)); }

it("#61 keeps the four RPC signatures, invoker security, and member-only execution", async () => {
  const rows = await owner<{ proname: string; args: string; prosecdef: boolean; anon: boolean; member: boolean }[]>`
    select proname, pg_get_function_identity_arguments(oid) as args, prosecdef,
      has_function_privilege('anon', oid, 'EXECUTE') as anon,
      has_function_privilege('authenticated', oid, 'EXECUTE') as member
    from pg_proc where pronamespace = 'public'::regnamespace
      and proname in ('open_app', 'pick_category', 'set_mixed', 'undo_pick')
    order by proname`;
  expect(rows.map(r => [r.proname, r.args, r.prosecdef, r.anon, r.member])).toEqual([
    ["open_app", "", false, false, true],
    ["pick_category", "p_plan jsonb", false, false, true],
    ["set_mixed", "p_merchant_key text, p_on boolean, p_seed_title_key text, p_seed_category_id uuid", false, false, true],
    ["undo_pick", "p_prior jsonb", false, false, true],
  ]);
});

describe("#61 D3: simultaneous first open", () => {
  it("both calls return a row while the first insert is held open; only one row exists", async () => {
    await withFixture(async (f, a, b) => {
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      let inserted!: () => void;
      const firstInserted = new Promise<void>(resolve => { inserted = resolve; });
      const first = a.begin(async tx => {
        await become(tx, "authenticated", f.a);
        const [result] = await tx`select * from public.open_app()`;
        inserted(); await gate;
        return result;
      });
      await firstInserted;
      const second = b.begin(async tx => {
        await become(tx, "authenticated", f.a);
        return (await tx`select * from public.open_app()`)[0];
      });
      try {
        expect(await Promise.race([second.then(() => "settled"), delay(100).then(() => "waiting")])).toBe("waiting");
      } finally { release(); }
      const [one, two] = await Promise.all([first, second]);
      expect(one).toMatchObject({ user_id: f.a });
      expect(two).toMatchObject({ user_id: f.a });
      expect(two!.baseline).toEqual(one!.baseline);
      const [count] = await owner<{ n: number }[]>`select count(*)::int as n from public.member_seen where user_id = ${f.a}`;
      expect(count!.n).toBe(1);
    });
  }, 20_000);
});

describe("#61 D2: deactivation against a category-writing RPC", () => {
  it("a pick paused after category validation blocks deactivation until its new pair can be handled", async () => {
    await withFixture(async (f, a, b) => {
      let unblock!: () => void;
      const gate = new Promise<void>(resolve => { unblock = resolve; });
      let locked!: () => void;
      const didLock = new Promise<void>(resolve => { locked = resolve; });
      const blocker = owner.begin(async tx => {
        await tx`select id from public.transactions where id = ${f.transaction} for update`;
        locked(); await gate;
      });
      await didLock;
      let pid!: number;
      const picking = a.begin(async tx => {
        await become(tx, "authenticated", f.a);
        const [backend] = await tx<{ pid: number }[]>`select pg_backend_pid() as pid`;
        pid = backend!.pid;
        await pick(tx, f, f.first);
      });
      try {
        let waiting = false;
        for (let i = 0; i < 50; i++) {
          if (pid) {
            const [state] = await owner<{ blocked: boolean }[]>`
              select cardinality(pg_blocking_pids(${pid})) > 0 as blocked`;
            if (state!.blocked) { waiting = true; break; }
          }
          await delay(20);
        }
        expect(waiting, "pick must reach its transaction-row lock before deactivation").toBe(true);
        // #180 S1 re-expression: the sheet was opened before the pick, so it showed 0 pairs. The pick's
        // new pair was never shown, so "Zapomnij" must now refuse (FH012) rather than forget it.
        const deactivating = b.begin(async tx => {
          await become(tx, "authenticated", f.b);
          await tx`select public.deactivate_category(${f.first}::uuid, null::uuid, true, 0)`;
        }).then(() => null, (error: { code?: string }) => error.code ?? "no code");
        try {
          expect(await Promise.race([deactivating.then(() => "settled"), delay(100).then(() => "waiting")]))
            .toBe("waiting");
        } finally { unblock(); }
        const [, , refusal] = await Promise.all([blocker, picking, deactivating]);
        expect(refusal).toBe("FH012");
        expect(await pair(f)).toMatchObject({ category_id: f.first });
        const [category] = await owner<{ active: boolean }[]>`select active from public.categories where id = ${f.first}`;
        expect(category!.active).toBe(true);
      } finally { unblock(); await blocker.catch(() => {}); await picking.catch(() => {}); }
    });
  }, 20_000);
  for (const operation of ["pick row and pair", "pick pair different from row", "set_mixed seed"] as const) {
    async function write(tx: TransactionSql, f: Fixture) {
      if (operation === "set_mixed seed") {
        await tx`select public.set_mixed(${f.key}, true, ${"INVENTED TITLE"}, ${f.first}::uuid)`;
      } else {
        await pick(tx, f, operation === "pick row and pair" ? f.first : f.second, f.first);
      }
    }
    it(`${operation}: deactivation first makes the write refuse and leaves no inactive pair`, async () => {
      await withFixture(async (f, a, b) => {
        // #180 S1 re-expression: the sheet showed the category's 0 pairs.
        await a.begin(async tx => { await become(tx, "authenticated", f.a);
          await tx`select public.deactivate_category(${f.first}::uuid, null::uuid, true, 0)`; });
        const outcome = await b.begin(async tx => { await become(tx, "authenticated", f.b);
          return attempt(tx, sp => write(sp, f).then(() => [])); });
        expect(outcome.refused).toBe(true);
        expect(await pair(f)).toBeUndefined();
      });
    });
    // #180 S1 re-expression: this used to end "then forget its pair". The sheet was opened before the
    // write and showed 0 pairs; the write's pair was never shown, so the deactivation must now wait,
    // then refuse with FH012, leaving that pair and the category as they were.
    it(`${operation}: write first makes deactivation wait, then refuse (FH012) and keep its pair`, async () => {
      await withFixture(async (f, a, b) => {
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        let written!: () => void;
        const didWrite = new Promise<void>(resolve => { written = resolve; });
        const first = a.begin(async tx => { await become(tx, "authenticated", f.a);
          await write(tx, f); written(); await gate; });
        await didWrite;
        const second = b.begin(async tx => { await become(tx, "authenticated", f.b);
          await tx`select public.deactivate_category(${f.first}::uuid, null::uuid, true, 0)`; })
          .then(() => null, (error: { code?: string }) => error.code ?? "no code");
        try { expect(await Promise.race([second.then(() => "settled"), delay(100).then(() => "waiting")])).toBe("waiting"); }
        finally { release(); }
        const [, refusal] = await Promise.all([first, second]);
        expect(refusal).toBe("FH012");
        expect(await pair(f)).toMatchObject({ category_id: f.first });
        const [category] = await owner<{ active: boolean }[]>`select active from public.categories where id = ${f.first}`;
        expect(category!.active).toBe(true);
      });
    }, 20_000);
    it(`${operation}: write first, then move, leaves its pair on the active target`, async () => {
      await withFixture(async (f, a, b) => {
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        let written!: () => void;
        const didWrite = new Promise<void>(resolve => { written = resolve; });
        const first = a.begin(async tx => { await become(tx, "authenticated", f.a);
          await write(tx, f); written(); await gate; });
        await didWrite;
        const second = b.begin(async tx => { await become(tx, "authenticated", f.b);
          await tx`select public.deactivate_category(${f.first}::uuid, ${f.second}::uuid, false)`; });
        try { expect(await Promise.race([second.then(() => "settled"), delay(100).then(() => "waiting")])).toBe("waiting"); }
        finally { release(); }
        await Promise.all([first, second]);
        expect(await pair(f)).toMatchObject({ category_id: f.second });
        const [category] = await owner<{ active: boolean }[]>`select active from public.categories where id = ${f.first}`;
        expect(category!.active).toBe(false);
      });
    }, 20_000);
  }
});

describe("#61 D4: Cofnij only reverts its own merchant write", () => {
  for (const priorPair of [false, true]) {
    for (const interference of ["other member overwrites", "pair deleted", "none"] as const) {
      it(`${priorPair ? "replaced" : "created"} pair; ${interference}; own transaction restored`, async () => {
        await withFixture(async (f, a, b) => {
          if (priorPair) await owner`insert into public.merchant_categories (merchant_key, category_id, origin)
            values (${f.key}, ${f.first}, 'import')`;
          const prior = await a.begin(async tx => { await become(tx, "authenticated", f.a); return pick(tx, f, f.second); });
          if (interference === "other member overwrites") await b.begin(async tx => {
            await become(tx, "authenticated", f.b);
            await pick(tx, f, f.first);
          });
          if (interference === "pair deleted") await b.begin(async tx => {
            await become(tx, "authenticated", f.b);
            await tx`delete from public.merchant_categories where merchant_key = ${f.key}`;
          });
          await a.begin(async tx => { await become(tx, "authenticated", f.a);
            await tx`select public.undo_pick(${tx.json(prior as never)}::jsonb)`; });
          expect(await row(f)).toMatchObject({ category_id: null, category_source: null });
          const result = await pair(f);
          if (interference === "other member overwrites") expect(result).toMatchObject({ category_id: f.first, updated_by: f.b });
          else if (interference === "pair deleted" || !priorPair) expect(result).toBeUndefined();
          else expect(result).toMatchObject({ category_id: f.first, origin: "user" });
        });
      });
    }
  }
  it("two Cofnij calls for one pick leave the transaction restored and the created pair absent", async () => {
    await withFixture(async (f, a) => {
      const prior = await a.begin(async tx => { await become(tx, "authenticated", f.a); return pick(tx, f, f.second); });
      for (let i = 0; i < 2; i++) await a.begin(async tx => { await become(tx, "authenticated", f.a);
        await tx`select public.undo_pick(${tx.json(prior as never)}::jsonb)`; });
      expect(await row(f)).toMatchObject({ category_id: null, category_source: null });
      expect(await pair(f)).toBeUndefined();
    });
  });
  it("a prior state naming a never-existing pair does not create it, but restores its transaction", async () => {
    await withFixture(async (f, a) => {
      const prior = await a.begin(async tx => { await become(tx, "authenticated", f.a); return pick(tx, f, f.second); });
      await a.begin(async tx => { await become(tx, "authenticated", f.a);
        await tx`delete from public.merchant_categories where merchant_key = ${f.key}`;
        const forged = { ...(prior as object), pairs: [{ merchantKey: f.key, titleKey: null,
          pair: { categoryId: f.first, origin: "import" } }] };
        await tx`select public.undo_pick(${tx.json(forged)}::jsonb)`;
      });
      expect(await pair(f)).toBeUndefined();
      expect(await row(f)).toMatchObject({ category_id: null, category_source: null });
    });
  });
});
