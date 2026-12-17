/**
 * #180 S3 (T12), verifier: `save_comment` refuses a version the member did not see (FH013), in the
 * database, including two members' first comments at once (the conditional upsert).
 *
 * Single-session cases run in transactions that are always rolled back. The two-session races need
 * committed rows: each builds an invented fixture, commits it, and deletes it afterwards (then checks
 * nothing of it is left). Versions are passed as text and cast in SQL: postgres.js would serialise a
 * timestamptz parameter through a JS Date and cut it to milliseconds. Every value is invented.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql, TransactionSql } from "postgres";
import {
  attempt, become, becomeOwner, connect, createUser, inRolledBackTransaction, insertAccount, insertConnection,
  insertRawPayload, insertTransaction, provision, seedHousehold,
} from "../rls/support.ts";

let sql: Sql;
beforeAll(async () => { sql = await connect(); }, 30_000);
afterAll(async () => { if (sql) await sql.end({ timeout: 5 }); });

async function version(tx: TransactionSql | Sql, id: string): Promise<string | null> {
  const [row] = await tx<{ v: string }[]>`select updated_at::text as v from public.transaction_comments where transaction_id = ${id}`;
  return row?.v ?? null;
}
async function body(tx: TransactionSql | Sql, id: string): Promise<string | null> {
  const [row] = await tx<{ body: string }[]>`select body from public.transaction_comments where transaction_id = ${id}`;
  return row?.body ?? null;
}
const save = (tx: TransactionSql, id: string, text: string, seen: string | null) =>
  attempt(tx, (sp) => sp`select * from public.save_comment(${id}::uuid, ${text}, ${seen}::text::timestamptz)`);
/** The guard trigger stamps now() — one value per transaction — so a second "member" in the same
 * rolled-back transaction needs a distinct stamp: written with triggers off, as another save would. */
async function bump(tx: TransactionSql, id: string, at: string, text: string) {
  await tx`set local session_replication_role = replica`;
  await tx`update public.transaction_comments set updated_at = ${at}::text::timestamptz, body = ${text} where transaction_id = ${id}`;
  await tx`set local session_replication_role = origin`;
}

describe("S3 in one session", () => {
  it("seen version saves; a stale one is refused with FH013 and the stored comment is the newer one", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const id = h.transactionId;
      await become(tx, "authenticated", h.memberId);
      expect((await save(tx, id, "Invented v1", null)).refused).toBe(false);
      await becomeOwner(tx);
      const v1 = await version(tx, id);
      await bump(tx, id, "2031-01-02 03:04:05.678901+00", "Invented v2 by B");
      await become(tx, "authenticated", h.memberId);
      const stale = await save(tx, id, "Invented v3 by A", v1);
      expect(stale.code).toBe("FH013");
      expect((await save(tx, id, "Invented v3 by A", "2031-01-02 03:04:05.678901+00")).refused).toBe(false);
      await becomeOwner(tx);
      expect(await body(tx, id)).toBe("Invented v3 by A");
    });
  });

  it("null (no comment seen) over an existing comment → FH013; a version over no comment → FH013", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      await become(tx, "authenticated", h.memberId);
      expect((await save(tx, h.transactionId, "Invented v1", "2030-01-01 00:00:00+00")).code).toBe("FH013");
      expect((await save(tx, h.transactionId, "Invented v1", null)).refused).toBe(false);
      expect((await save(tx, h.transactionId, "Invented v2", null)).code).toBe("FH013");
      await becomeOwner(tx);
      expect(await body(tx, h.transactionId)).toBe("Invented v1");
    });
  });

  it("a version one microsecond off is refused; the same instant in another offset is accepted", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const id = h.transactionId;
      await become(tx, "authenticated", h.memberId);
      await save(tx, id, "Invented v1", null);
      await becomeOwner(tx);
      await bump(tx, id, "2031-06-07 08:09:10.123456+00", "Invented v1");
      await become(tx, "authenticated", h.memberId);
      expect((await save(tx, id, "Invented off", "2031-06-07 08:09:10.123455+00")).code).toBe("FH013");
      expect((await save(tx, id, "Invented off", "2031-06-07 08:09:10.123+00")).code).toBe("FH013");
      expect((await save(tx, id, "Invented Warsaw", "2031-06-07T10:09:10.123456+02:00")).refused).toBe(false);
      await becomeOwner(tx);
      expect(await body(tx, id)).toBe("Invented Warsaw");
    });
  });

  it("a refused save writes nothing: no log row, no change to who has cleared the row", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const id = h.transactionId;
      await become(tx, "authenticated", h.memberId);
      await save(tx, id, "Invented v1", null);
      await becomeOwner(tx);
      await tx`delete from public.transaction_cleared where transaction_id = ${id}`;
      const log = (await tx<{ log: number }[]>`select count(*)::int as log from public.activity_log where entity_id = ${id}`)[0]!.log;
      await become(tx, "authenticated", h.memberId);
      expect((await save(tx, id, "Invented stale", null)).code).toBe("FH013");
      expect((await save(tx, id, "", "2030-01-01 00:00:00+00")).code).toBe("FH013");
      await becomeOwner(tx);
      const after = (await tx<{ after: number }[]>`select count(*)::int as after from public.activity_log where entity_id = ${id}`)[0]!.after;
      expect(after).toBe(log);
      expect(await tx`select 1 from public.transaction_cleared where transaction_id = ${id}`).toHaveLength(0);
      expect(await body(tx, id)).toBe("Invented v1");
    });
  });

  it("empty text with null and no comment is a no-op; with the seen version it deletes (AC18 as today)", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const id = h.transactionId;
      await become(tx, "authenticated", h.memberId);
      const none = await save(tx, id, "  \t", null);
      expect(none.refused).toBe(false);
      await becomeOwner(tx);
      expect(await body(tx, id)).toBeNull();
      await become(tx, "authenticated", h.memberId);
      await save(tx, id, "Invented to delete", null);
      await becomeOwner(tx);
      const seen = await version(tx, id);
      await become(tx, "authenticated", h.memberId);
      expect((await save(tx, id, " \n", seen)).refused).toBe(false);
      await becomeOwner(tx);
      expect(await body(tx, id)).toBeNull();
    });
  });

  // CZĘŚCI AC66/AC67 moved the limit to 2000; the order this test protects is unchanged.
  it("the 2000-character limit (23514) and the hidden-row refusal (22023) still come first as before", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      await become(tx, "authenticated", h.memberId);
      expect((await save(tx, h.transactionId, "x".repeat(2001), null)).code).toBe("23514");
      expect((await save(tx, crypto.randomUUID(), "Invented", null)).code).toBe("22023");
    });
  });

  it("signatures: only save_comment(uuid,text,timestamptz); invoker, member-only; delete_comment(uuid) unchanged", async () => {
    const rows = await sql<{ sig: string; secdef: boolean; anon: boolean; member: boolean }[]>`
      select p.oid::regprocedure::text as sig, p.prosecdef as secdef,
        has_function_privilege('anon', p.oid, 'EXECUTE') as anon, has_function_privilege('authenticated', p.oid, 'EXECUTE') as member
        from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('save_comment', 'delete_comment') order by 1`;
    expect(rows).toEqual([
      { sig: "delete_comment(uuid)", secdef: false, anon: false, member: true },
      { sig: "save_comment(uuid,text,timestamp with time zone)", secdef: false, anon: false, member: true },
    ]);
  });
});

// ---- two sessions, committed fixtures ------------------------------------------------------------

type F = { a: string; b: string; connection: string; account: string; raw: string; tx: string };
async function fixture(): Promise<F> {
  return sql.begin(async (t) => {
    const a = await createUser(t, "s180c-a");
    const b = await createUser(t, "s180c-b");
    await provision(t, a); await provision(t, b);
    const connection = await insertConnection(t);
    const account = await insertAccount(t, connection);
    const raw = await insertRawPayload(t, connection);
    const tx = await insertTransaction(t, account, raw);
    return { a, b, connection, account, raw, tx };
  });
}
async function cleanup(f: F) {
  await sql.begin(async (t) => {
    await t`delete from public.transaction_comments where transaction_id = ${f.tx}`;
    await t`delete from public.transaction_cleared where transaction_id = ${f.tx}`;
    await t`delete from public.transactions where id = ${f.tx}`;
    await t`delete from public.raw_payloads where id = ${f.raw}`;
    await t`delete from public.accounts where id = ${f.account}`;
    await t`delete from public.bank_connections where id = ${f.connection}`;
    await t`delete from public.member_seen where user_id in (${f.a}, ${f.b})`;
    await t`delete from public.activity_log where actor in (${f.a}, ${f.b}) or entity_id in (${f.tx}, ${f.account}, ${f.connection}, ${f.raw})`;
    await t`delete from public.household_members where user_id in (${f.a}, ${f.b})`;
    await t`delete from auth.users where id in (${f.a}, ${f.b})`;
  });
  const [left] = await sql<{ n: number }[]>`select (
      (select count(*) from public.transactions where id = ${f.tx})
    + (select count(*) from public.transaction_comments where transaction_id = ${f.tx})
    + (select count(*) from public.activity_log where actor in (${f.a}, ${f.b}) or entity_id = ${f.tx})
    + (select count(*) from auth.users where id in (${f.a}, ${f.b})))::int as n`;
  if (left!.n !== 0) throw new Error(`fixture cleanup left ${left!.n} rows`);
}
async function withFixture(body_: (f: F, s1: Sql, s2: Sql) => Promise<void>) {
  const f = await fixture();
  const s1 = await connect(), s2 = await connect();
  try { await body_(f, s1, s2); }
  finally { await s1.end({ timeout: 5 }); await s2.end({ timeout: 5 }); await cleanup(f); }
}
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
const codeOr = <T>(p: Promise<T>) => p.then(() => null, (e: { code?: string }) => e.code ?? "no code");

/** Session 1 runs `first` and holds its transaction open (commit or roll back on release); session 2's
 * save starts meanwhile. Returns whether session 2 waited, and session 2's refusal code (null: saved). */
async function race(f: F, s1: Sql, s2: Sql, first: (t: TransactionSql) => Promise<unknown>,
  second: { user: string; text: string; seen: string | null }, end: "commit" | "rollback" = "commit") {
  let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
  let ready!: () => void; const reached = new Promise<void>((r) => { ready = r; });
  const one = codeOr(s1.begin(async (t) => {
    try { await first(t); } finally { ready(); }
    await gate;
    if (end === "rollback") throw Object.assign(new Error("intentional rollback"), { code: "ROLLBACK" });
  }));
  await reached;
  const two = codeOr(s2.begin(async (t) => {
    await become(t, "authenticated", second.user);
    await t`select * from public.save_comment(${f.tx}::uuid, ${second.text}, ${second.seen}::text::timestamptz)`;
  }));
  let waited = false;
  try { waited = (await Promise.race([two.then(() => "settled"), delay(150).then(() => "waiting")])) === "waiting"; }
  finally { release(); }
  return { first: await one, second: await two, waited };
}

describe("S3 across two sessions", () => {
  it("two members' first comment at once: the second waits on the first's insert, then FH013; the first stays", async () => {
    await withFixture(async (f, s1, s2) => {
      const r = await race(f, s1, s2, async (t) => {
        await become(t, "authenticated", f.a);
        await t`select * from public.save_comment(${f.tx}::uuid, 'Invented A first', null)`;
      }, { user: f.b, text: "Invented B first", seen: null });
      expect(r.first).toBeNull();
      expect(r.waited).toBe(true);
      expect(r.second).toBe("FH013");
      expect(await body(sql, f.tx)).toBe("Invented A first");
    });
  }, 20_000);

  it("the first member's insert rolls back: the second, waiting, then saves (no false refusal)", async () => {
    await withFixture(async (f, s1, s2) => {
      const r = await race(f, s1, s2, async (t) => {
        await become(t, "authenticated", f.a);
        await t`select * from public.save_comment(${f.tx}::uuid, 'Invented A abandoned', null)`;
      }, { user: f.b, text: "Invented B kept", seen: null }, "rollback");
      expect(r.first).toBe("ROLLBACK");
      expect(r.waited).toBe(true);
      expect(r.second).toBeNull();
      expect(await body(sql, f.tx)).toBe("Invented B kept");
    });
  }, 20_000);

  it("B's edit is open when A empties the comment it saw (v1): A waits, then FH013; B's new text survives", async () => {
    await withFixture(async (f, s1, s2) => {
      await sql.begin(async (t) => {
        await become(t, "authenticated", f.a);
        await t`select * from public.save_comment(${f.tx}::uuid, 'Invented v1', null)`;
      });
      const v1 = await version(sql, f.tx);
      const r = await race(f, s1, s2, async (t) => {
        await become(t, "authenticated", f.b);
        await t`select * from public.save_comment(${f.tx}::uuid, 'Invented B v2', ${v1}::text::timestamptz)`;
      }, { user: f.a, text: "   ", seen: v1 });
      expect(r.first).toBeNull();
      expect(r.waited).toBe(true);
      expect(r.second).toBe("FH013");
      expect(await body(sql, f.tx)).toBe("Invented B v2");
    });
  }, 20_000);

  it("both edit the same seen version at once: the second waits on the row lock, then FH013; the first's text stays", async () => {
    await withFixture(async (f, s1, s2) => {
      await sql.begin(async (t) => {
        await become(t, "authenticated", f.a);
        await t`select * from public.save_comment(${f.tx}::uuid, 'Invented v1', null)`;
      });
      const v1 = await version(sql, f.tx);
      const r = await race(f, s1, s2, async (t) => {
        await become(t, "authenticated", f.a);
        await t`select * from public.save_comment(${f.tx}::uuid, 'Invented A v2', ${v1}::text::timestamptz)`;
      }, { user: f.b, text: "Invented B v2", seen: v1 });
      expect(r.first).toBeNull();
      expect(r.waited).toBe(true);
      expect(r.second).toBe("FH013");
      expect(await body(sql, f.tx)).toBe("Invented A v2");
    });
  }, 20_000);
});
