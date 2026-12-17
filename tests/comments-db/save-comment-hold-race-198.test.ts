/**
 * #198 (Codex A3-2) verification: `save_comment` against a concurrent `pair_hold` and the sync's writes,
 * in two real sessions on the local database. Contract K1-K3: `.ai/review/codex-a3-2-impl.md`.
 *
 * Cross-session races need committed rows, so each test builds an invented fixture, commits it, and
 * deletes it afterwards (then checks nothing of it is left). The carry switch is turned on only inside
 * the pairing session's own transaction and set back before that transaction commits, so its
 * committed value never changes.
 *
 * Mutation controls run a session-local copy of the function (`pg_temp`), never a schema change.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql, TransactionSql } from "postgres";
import { become, connect, createUser, insertAccount, insertConnection, insertRawPayload, provision } from "../rls/support.ts";

let owner: Sql;
beforeAll(async () => { owner = await connect(); }, 30_000);
afterAll(async () => { if (owner) await owner.end({ timeout: 5 }); });

// Today in Warsaw, so the fixture sits in an open month whatever day the suite runs.
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Warsaw" }).format(new Date());
const MARKER = "\n— z blokady:\n";

type F = { member: string; connection: string; account: string; raw: string;
  hold: string; holdRef: string; booked: string };

async function txRow(tx: TransactionSql, account: string, raw: string, status: "HOLD" | "BOOK") {
  const ref = `invented-198-${crypto.randomUUID()}`;
  const [r] = await tx<{ id: string }[]>`insert into public.transactions
    (account_id, entry_reference, booking_date, transaction_date, transaction_date_resolved,
     status, amount_minor, currency, direction, merchant_display, raw_payload_id)
    values (${account}, ${ref}, ${status === "BOOK" ? today : null}, ${today}, ${today},
      ${status}, 2371, 'PLN', 'DBIT', 'Invented kiosk 198', ${raw}) returning id`;
  return { id: r!.id, ref };
}

async function fixture(): Promise<F> {
  return owner.begin(async tx => {
    const member = await createUser(tx, "race198-member");
    await provision(tx, member);
    const connection = await insertConnection(tx);
    const account = await insertAccount(tx, connection);
    const raw = await insertRawPayload(tx, connection);
    const hold = await txRow(tx, account, raw, "HOLD");
    const booked = await txRow(tx, account, raw, "BOOK");
    return { member, connection, account, raw, hold: hold.id, holdRef: hold.ref, booked: booked.id };
  });
}

async function cleanup(f: F) {
  const ids = [f.hold, f.booked];
  const entities = [...ids, f.account, f.connection, f.raw, f.member];
  await owner.begin(async tx => {
    await tx`delete from public.transaction_comments where transaction_id in ${tx(ids)}`;
    await tx`delete from public.transaction_cleared where transaction_id in ${tx(ids)}`;
    await tx`delete from public.transactions where id in ${tx(ids)}`;
    await tx`delete from public.raw_payloads where id = ${f.raw}`;
    await tx`delete from public.accounts where id = ${f.account}`;
    await tx`delete from public.bank_connections where id = ${f.connection}`;
    await tx`delete from public.member_seen where user_id = ${f.member}`;
    await tx`delete from public.activity_log where actor = ${f.member} or entity_id in ${tx(entities)}`;
    await tx`delete from public.household_members where user_id = ${f.member}`;
    await tx`delete from auth.users where id = ${f.member}`;
  });
  const [left] = await owner<{ n: number }[]>`select (
      (select count(*) from public.transactions where id in ${owner(ids)})
    + (select count(*) from public.transaction_comments where transaction_id in ${owner(ids)})
    + (select count(*) from public.transaction_cleared where transaction_id in ${owner(ids)})
    + (select count(*) from public.activity_log where actor = ${f.member} or entity_id in ${owner(entities)})
    + (select count(*) from auth.users where id = ${f.member}))::int as n`;
  if (left!.n !== 0) throw new Error(`fixture cleanup left ${left!.n} rows`);
}

async function withFixture(body: (f: F, s1: Sql, s2: Sql) => Promise<void>) {
  const f = await fixture();
  const s1 = await connect(), s2 = await connect();
  try { await body(f, s1, s2); }
  finally { await s1.end({ timeout: 5 }); await s2.end({ timeout: 5 }); await cleanup(f); }
}

const delay = (ms: number) => new Promise(r => setTimeout(r, ms));
type Settled<T> = { ok: true; value: T } | { ok: false; code: string | null; message: string };
async function settle<T>(p: Promise<T>): Promise<Settled<T>> {
  try { return { ok: true, value: await p }; }
  catch (e) { const r = e as { code?: string; message?: string };
    return { ok: false, code: r.code ?? null, message: r.message ?? String(e) }; }
}

type Step<T> = (tx: TransactionSql) => Promise<T>;
type Race<A, B> = { first: Settled<A>; second: Settled<B>; secondWaitedOnFirst: boolean };

/**
 * Session 1 runs `first` and stays open; session 2 starts `second`. We poll until session 2 is blocked
 * by session 1 (or settles without waiting), hold session 1 open for `holdMs` more (past the deadlock
 * detector's 1 s default when asked), then commit session 1.
 */
async function race<A, B>(s1: Sql, s2: Sql, first: Step<A>, second: Step<B>, holdMs = 50): Promise<Race<A, B>> {
  let pid1 = 0, pid2 = 0;
  let release!: () => void; const gate = new Promise<void>(r => { release = r; });
  let reached!: () => void; const ready = new Promise<void>(r => { reached = r; });
  const one = settle(s1.begin(async tx => {
    const [p] = await tx<{ pid: number }[]>`select pg_backend_pid() as pid`; pid1 = p!.pid;
    try { return await first(tx); } finally { reached(); await gate; }
  }) as Promise<A>);
  await ready;
  let done = false;
  const two = settle(s2.begin(async tx => {
    const [p] = await tx<{ pid: number }[]>`select pg_backend_pid() as pid`; pid2 = p!.pid;
    return second(tx);
  }) as Promise<B>).finally(() => { done = true; });
  let waited = false;
  try {
    for (let i = 0; i < 200 && !done; i++) {
      if (pid2) {
        const [s] = await owner<{ pids: number[] }[]>`select pg_blocking_pids(${pid2}) as pids`;
        if (s!.pids.includes(pid1)) { waited = true; break; }
      }
      await delay(10);
    }
    if (waited) await delay(holdMs);
  } finally { release(); }
  const [a, b] = await Promise.all([one, two]);
  return { first: a, second: b, secondWaitedOnFirst: waited };
}

// ---- the operations ----------------------------------------------------------------------------

/** pair_hold as the sync calls it (service_role), with the carries on for this transaction only. */
function pairHold(f: F): Step<void> {
  return async tx => {
    const [c] = await tx<{ carry: boolean }[]>`select carry from private.carry_settings`;
    await tx`update private.carry_settings set carry = true`;
    await become(tx, "service_role", null);
    await tx`select public.pair_hold(${f.hold}::uuid, ${f.booked}::uuid)`;
    await tx.unsafe("reset role");
    await tx`update private.carry_settings set carry = ${c!.carry}`;
  };
}

/** A member (aal2) saving a comment, through `fn` (the real function, or a pg_temp mutant). */
function save(f: F, id: () => string, body: string, mutant?: string): Step<unknown> {
  return async tx => {
    let fn = "public.save_comment";
    if (mutant) { await tx.unsafe(mutant); fn = "pg_temp.save_comment_mutant"; }
    await become(tx, "authenticated", f.member);
    // #180 S3 re-expression: the member saw no comment on this row (version null).
    return tx.unsafe(`select * from ${fn}($1::uuid, $2::text, null::timestamptz)`, [id(), body]);
  };
}

/** The sync's page upsert of the hold, with a changed amount (fires the amount-change trigger,
 *  which takes the pairing advisory lock after the row lock). */
function syncUpsertHold(f: F): Step<void> {
  return async tx => {
    await become(tx, "service_role", null);
    await tx`insert into public.transactions
      (account_id, entry_reference, booking_date, transaction_date, transaction_date_resolved,
       status, amount_minor, currency, direction, merchant_display, raw_payload_id)
      values (${f.account}, ${f.holdRef}, null, ${today}, ${today}, 'HOLD', 2400, 'PLN', 'DBIT',
        'Invented kiosk 198', ${f.raw})
      on conflict (account_id, entry_reference) do update
        set amount_minor = excluded.amount_minor, merchant_display = excluded.merchant_display`;
  };
}

/** The sync's hold flip pending -> expired (expireHolds). */
function syncExpireHold(f: F): Step<void> {
  return async tx => {
    await become(tx, "service_role", null);
    await tx`update public.transactions set hold_state = 'expired'
      where id = ${f.hold} and status = 'HOLD' and hold_state = 'pending'`;
  };
}

async function comments(f: F) {
  const rows = await owner<{ transaction_id: string; body: string }[]>`
    select transaction_id, body from public.transaction_comments
     where transaction_id in (${f.hold}, ${f.booked})`;
  return { hold: rows.find(r => r.transaction_id === f.hold)?.body ?? null,
    booked: rows.find(r => r.transaction_id === f.booked)?.body ?? null };
}
async function holdState(f: F) {
  const [r] = await owner<{ hold_state: string; paired_with: string | null }[]>`
    select hold_state, paired_with from public.transactions where id = ${f.hold}`;
  return r!;
}
async function seedComment(f: F, id: string, body: string) {
  await owner.begin(async tx => {
    await become(tx, "authenticated", f.member);
    await tx`select public.save_comment(${id}::uuid, ${body})`;
  });
}

// ---- mutants (session-local copies) ------------------------------------------------------------

const MIGRATIONS = fileURLToPath(new URL("../../supabase/migrations/", import.meta.url));
function bodyOf(file: string, fn: string): string {
  const text = readFileSync(MIGRATIONS + file, "utf8");
  const start = text.indexOf(`function public.${fn}(`);
  const open = text.indexOf("as $$", start) + "as $$".length;
  return text.slice(open, text.indexOf("$$;", open));
}
async function deployedSrc(fn: string) {
  const [r] = await owner<{ src: string }[]>`select prosrc as src from pg_proc
    where oid = ${`public.${fn}`}::regproc`;
  return r!.src;
}
// #180 S3 re-expression: the mutant takes the version argument the deployed body now reads.
function mutant(src: string) {
  return `create or replace function pg_temp.save_comment_mutant(transaction_id uuid, body text, p_expected_updated_at timestamptz default null)
    returns public.transaction_comments language plpgsql security invoker set search_path = ''
    as $mutant$${src.replaceAll("save_comment.", "save_comment_mutant.")}$mutant$`;
}

// =================================================================================================

describe("#198 K1: save_comment racing pair_hold on the same hold", () => {
  it("pair_hold first (open, H paired, comment carried): the save waits, then is refused; no comment on H", async () => {
    await withFixture(async (f, s1, s2) => {
      const r = await race(s1, s2, pairHold(f), save(f, () => f.hold, "Invented note while booking"));
      expect(r.first.ok).toBe(true);
      expect(r.secondWaitedOnFirst, "the save must wait for pair_hold's row lock").toBe(true);
      expect(r.second).toMatchObject({ ok: false, code: "22023" });
      expect(!r.second.ok && r.second.message).toContain("does not exist");
      expect(await holdState(f)).toEqual({ hold_state: "paired", paired_with: f.booked });
      expect(await comments(f)).toEqual({ hold: null, booked: null });
    });
  }, 20_000);

  it("pair_hold first, H already had a comment: the overwrite is refused and the old text reaches B intact", async () => {
    await withFixture(async (f, s1, s2) => {
      await seedComment(f, f.hold, "Invented earlier note");
      const r = await race(s1, s2, pairHold(f), save(f, () => f.hold, "Invented replacement"));
      expect(r.secondWaitedOnFirst).toBe(true);
      expect(r.second).toMatchObject({ ok: false, code: "22023" });
      expect(await comments(f)).toEqual({ hold: null, booked: "Invented earlier note" });
    });
  }, 20_000);

  it("pair_hold first, the save is an empty text (delete): refused too, the carried comment survives on B", async () => {
    await withFixture(async (f, s1, s2) => {
      await seedComment(f, f.hold, "Invented note to keep");
      const r = await race(s1, s2, pairHold(f), save(f, () => f.hold, "   "));
      expect(r.secondWaitedOnFirst).toBe(true);
      expect(r.second).toMatchObject({ ok: false, code: "22023" });
      expect(await comments(f)).toEqual({ hold: null, booked: "Invented note to keep" });
    });
  }, 20_000);

  it("save first (open): pair_hold waits, then carries the saved comment to B", async () => {
    await withFixture(async (f, s1, s2) => {
      const r = await race(s1, s2, save(f, () => f.hold, "Invented note saved first"), pairHold(f));
      expect(r.first.ok).toBe(true);
      expect(r.secondWaitedOnFirst, "pair_hold must wait for the save's share lock").toBe(true);
      expect(r.second.ok).toBe(true);
      expect(await holdState(f)).toEqual({ hold_state: "paired", paired_with: f.booked });
      expect(await comments(f)).toEqual({ hold: null, booked: "Invented note saved first" });
    });
  }, 20_000);

  it("save first, B has its own comment: pair_hold waits, then appends the saved text after the marker", async () => {
    await withFixture(async (f, s1, s2) => {
      await seedComment(f, f.booked, "Invented booked note");
      const r = await race(s1, s2, save(f, () => f.hold, "Invented hold note"), pairHold(f));
      expect(r.secondWaitedOnFirst).toBe(true);
      expect(r.second.ok).toBe(true);
      // As serially (holds-job2-carries AC4a): the append copies the text to B and leaves H's row in place.
      expect(await comments(f)).toEqual({ hold: "Invented hold note", booked: `Invented booked note${MARKER}Invented hold note` });
    });
  }, 20_000);

  it("a save of a hold that is already paired (committed) is refused immediately, without waiting", async () => {
    await withFixture(async (f, s1, s2) => {
      await owner.begin(pairHold(f));
      const r = await race(s1, s2, async () => {}, save(f, () => f.hold, "Invented late note"));
      expect(r.secondWaitedOnFirst).toBe(false);
      expect(r.second).toMatchObject({ ok: false, code: "22023" });
      expect(await comments(f)).toEqual({ hold: null, booked: null });
    });
  }, 20_000);

  // #180 S3 re-expression: this used to end "and ends as the last writer's text". Both members saw no
  // comment (version null); the second may no longer overwrite a first comment it never saw.
  it("two saves on one hold do not block each other on the share lock (only on the comment row)", async () => {
    await withFixture(async (f, s1, s2) => {
      // The second save waits on the first's uncommitted comment insert (the primary key), then is
      // refused with FH013; the first comment stays.
      const r = await race(s1, s2, save(f, () => f.hold, "Invented first"), save(f, () => f.hold, "Invented second"));
      expect(r.first.ok).toBe(true);
      expect(r.secondWaitedOnFirst).toBe(true);
      expect(r.second).toMatchObject({ ok: false, code: "FH013" });
      expect(await comments(f)).toEqual({ hold: "Invented first", booked: null });
    });
  }, 20_000);
});

describe("#198 K2: a save on the booked side B, which pair_hold also locks", () => {
  // #180 S3 re-expression: this used to end "then wins as the last writer". The member opened B with no
  // comment (version null); the carry put one there meanwhile, so the save is now refused (FH013) and the
  // carried hold text is kept.
  it("pair_hold first (H's comment moved to B): a save on B waits, then is refused (FH013); no deadlock", async () => {
    await withFixture(async (f, s1, s2) => {
      await seedComment(f, f.hold, "Invented hold text");
      const r = await race(s1, s2, pairHold(f), save(f, () => f.booked, "Invented booked text"), 1_500);
      expect(r.secondWaitedOnFirst).toBe(true);
      expect(r.second).toMatchObject({ ok: false, code: "FH013" });
      expect(await comments(f)).toEqual({ hold: null, booked: "Invented hold text" });
    });
  }, 20_000);

  it("save on B first: pair_hold waits, then appends H's comment to B's; no deadlock", async () => {
    await withFixture(async (f, s1, s2) => {
      await seedComment(f, f.hold, "Invented hold text");
      const r = await race(s1, s2, save(f, () => f.booked, "Invented booked text"), pairHold(f), 1_500);
      expect(r.secondWaitedOnFirst).toBe(true);
      expect(r.second.ok).toBe(true);
      expect((await comments(f)).booked).toBe(`Invented booked text${MARKER}Invented hold text`);
    });
  }, 20_000);
});

describe("#198 K2: no deadlock with the sync (order: each side first, held past deadlock_timeout)", () => {
  it("save first (holds H for share), then the sync upsert of H with a new amount: the upsert waits, both commit", async () => {
    await withFixture(async (f, s1, s2) => {
      const r = await race(s1, s2, save(f, () => f.hold, "Invented note before upsert"), syncUpsertHold(f), 1_500);
      expect(r.secondWaitedOnFirst).toBe(true);
      expect(r.first.ok).toBe(true);
      expect(r.second).toMatchObject({ ok: true });
      expect(await comments(f)).toEqual({ hold: "Invented note before upsert", booked: null });
    });
  }, 20_000);

  it("sync upsert of H first (row lock + pairing advisory lock): the save waits, then saves on the still-pending hold", async () => {
    await withFixture(async (f, s1, s2) => {
      const r = await race(s1, s2, syncUpsertHold(f), save(f, () => f.hold, "Invented note after upsert"), 1_500);
      expect(r.first.ok).toBe(true);
      expect(r.secondWaitedOnFirst).toBe(true);
      expect(r.second.ok).toBe(true);
      expect(await comments(f)).toEqual({ hold: "Invented note after upsert", booked: null });
    });
  }, 20_000);

  it("sync expire flip first: the save waits, then is refused; no comment on the expired hold", async () => {
    await withFixture(async (f, s1, s2) => {
      const r = await race(s1, s2, syncExpireHold(f), save(f, () => f.hold, "Invented note on expiring hold"), 1_500);
      expect(r.first.ok).toBe(true);
      expect(r.secondWaitedOnFirst).toBe(true);
      expect(r.second).toMatchObject({ ok: false, code: "22023" });
      expect((await holdState(f)).hold_state).toBe("expired");
      expect(await comments(f)).toEqual({ hold: null, booked: null });
    });
  }, 20_000);

  it("save first, then the sync expire flip: the flip waits, both commit", async () => {
    await withFixture(async (f, s1, s2) => {
      const r = await race(s1, s2, save(f, () => f.hold, "Invented note before expiry"), syncExpireHold(f), 1_500);
      expect(r.secondWaitedOnFirst).toBe(true);
      expect(r.first.ok && r.second.ok).toBe(true);
      expect((await holdState(f)).hold_state).toBe("expired");
    });
  }, 20_000);

  it("save holds H, the sync upsert queues on H, then the same session saves H again: no deadlock", async () => {
    await withFixture(async (f, s1, s2) => {
      // Session 1 re-enters save_comment (share lock again, FK key-share, on-conflict update) while the
      // upsert waits on H. A re-lock that queued behind the waiter would deadlock here.
      let pid1 = 0;
      let release!: () => void; const gate = new Promise<void>(r => { release = r; });
      let reached!: () => void; const ready = new Promise<void>(r => { reached = r; });
      const one = settle(s1.begin(async tx => {
        const [p] = await tx<{ pid: number }[]>`select pg_backend_pid() as pid`; pid1 = p!.pid;
        await save(f, () => f.hold, "Invented once")(tx);
        reached(); await gate;
        // The upsert is now queued on H; save again in the same transaction, over the version it just
        // saved (#180 S3 re-expression).
        await tx.unsafe(`select * from public.save_comment($1::uuid, $2::text,
          (select c.updated_at from public.transaction_comments as c where c.transaction_id = $1::uuid))`, [f.hold, "Invented twice"]);
        await delay(1_500);
      }));
      await ready;
      let pid2 = 0;
      const two = settle(s2.begin(async tx => {
        const [p] = await tx<{ pid: number }[]>`select pg_backend_pid() as pid`; pid2 = p!.pid;
        await syncUpsertHold(f)(tx);
      }));
      let queued = false;
      for (let i = 0; i < 200; i++) {
        if (pid2) {
          const [s] = await owner<{ pids: number[] }[]>`select pg_blocking_pids(${pid2}) as pids`;
          if (s!.pids.includes(pid1)) { queued = true; break; }
        }
        await delay(10);
      }
      release();
      const [a, b] = await Promise.all([one, two]);
      expect(queued).toBe(true);
      expect(a).toMatchObject({ ok: true });
      expect(b).toMatchObject({ ok: true });
      expect(await comments(f)).toEqual({ hold: "Invented twice", booked: null });
    });
  }, 20_000);
});

describe("#198 K3: everything else unchanged", () => {
  it("save_comment keeps its signature, invoker rights, search_path and privileges; delete_comment is byte-identical", async () => {
    const rows = await owner<{ proname: string; args: string; result: string; secdef: boolean; config: string[] | null;
      anon: boolean; member: boolean; service: boolean }[]>`
      select proname, pg_get_function_identity_arguments(oid) as args, pg_get_function_result(oid) as result,
        prosecdef as secdef, proconfig as config,
        has_function_privilege('anon', oid, 'EXECUTE') as anon,
        has_function_privilege('authenticated', oid, 'EXECUTE') as member,
        has_function_privilege('service_role', oid, 'EXECUTE') as service
      from pg_proc where pronamespace = 'public'::regnamespace and proname in ('save_comment', 'delete_comment')
      order by proname`;
    expect(rows.map(r => [r.proname, r.args, r.result, r.secdef, r.config, r.anon, r.member])).toEqual([
      ["delete_comment", "transaction_id uuid", "boolean", false, ["search_path=\"\""], false, true],
      // #180 S3 re-expression: the version the member saw is the third argument.
      ["save_comment", "transaction_id uuid, body text, p_expected_updated_at timestamp with time zone", "transaction_comments", false, ["search_path=\"\""], false, true],
    ]);
    expect(rows[0]!.service).toBe(rows[1]!.service);
    expect(await deployedSrc("delete_comment")).toBe(bodyOf("20261002120000_job2_transaction_comments.sql", "delete_comment"));
  });

  it("save_comment's body differs from the original only in the locked visibility check", async () => {
    const strip = (s: string) => s.replace(/\s+/g, " ").trim();
    const original = strip(bodyOf("20261002120000_job2_transaction_comments.sql", "save_comment"));
    const now = strip(await deployedSrc("save_comment"));
    const oldCheck = strip(`if not exists ( select 1 from public.transactions as t
       where t.id = save_comment.transaction_id and (t.status = 'BOOK' or t.hold_state = 'pending') ) then`);
    const newCheck = strip(`select t.id into v_locked from public.transactions as t
       where t.id = save_comment.transaction_id and (t.status = 'BOOK' or t.hold_state = 'pending') for share;
       if v_locked is null then`);
    expect(original).toContain(oldCheck);
    // #180 S3 re-expression: #198's body is now the base, and #180 may add only its version check —
    // the locked comment read and FH013 refusal after the visibility check, the delete only of an existing
    // comment, the conditional upsert and its FH013. Each splice must match, or this fails loudly.
    const of198 = original.replace(oldCheck, newCheck).replace("v_body text; begin", "v_body text; v_locked uuid; begin");
    expect(strip(bodyOf("20261029140000_save_comment_locks_transaction.sql", "save_comment"))).toBe(of198);
    const splice = (s: string, from: string, to: string) => { expect(s, from).toContain(from); return s.replace(from, to); };
    const fh013 = "raise exception 'FH013: the comment version changed' using errcode = 'FH013'; end if;";
    let expected = splice(of198, "using errcode = '22023'; end if; v_body := btrim",
      "using errcode = '22023'; end if; select c.* into v_row from public.transaction_comments as c where c.transaction_id = save_comment.transaction_id for update; "
      + `if v_row.updated_at is distinct from p_expected_updated_at then ${fh013} v_body := btrim`);
    expected = splice(expected, "if v_body = '' then delete from public.transaction_comments as c where c.transaction_id = save_comment.transaction_id; return null;",
      "if v_body = '' then if v_row.transaction_id is not null then delete from public.transaction_comments as c where c.transaction_id = save_comment.transaction_id; end if; return null;");
    expected = splice(expected, "do update set body = excluded.body returning c.* into v_row; return v_row;",
      `do update set body = excluded.body where c.updated_at = p_expected_updated_at returning c.* into v_row; if not found then ${fh013} return v_row;`);
    expect(now).toBe(expected);
  });

  it("the share lock needs UPDATE on transactions: authenticated has it, via a member-only UPDATE policy", async () => {
    const [p] = await owner<{ upd: boolean }[]>`select has_table_privilege('authenticated', 'public.transactions', 'UPDATE') as upd`;
    expect(p!.upd).toBe(true);
    const policies = await owner<{ roles: string[]; qual: string }[]>`select roles::text[] as roles, qual from pg_policies
      where schemaname = 'public' and tablename = 'transactions' and cmd in ('UPDATE', 'ALL')`;
    expect(policies.length).toBeGreaterThan(0);
    for (const policy of policies) expect(policy.qual).toContain("is_household_member()");
  });
});

describe("#198 controls: the race tests notice a broken save_comment (session-local pg_temp copies)", () => {
  it("M1, the pre-fix body (plain visibility read, no lock): the comment lands on the paired hold", async () => {
    const m = mutant(bodyOf("20261002120000_job2_transaction_comments.sql", "save_comment"));
    await withFixture(async (f, s1, s2) => {
      const r = await race(s1, s2, pairHold(f), save(f, () => f.hold, "Invented lost note", m));
      expect(r.second.ok, JSON.stringify(r.second)).toBe(true);
      expect((await holdState(f)).hold_state).toBe("paired");
      expect(await comments(f)).toEqual({ hold: "Invented lost note", booked: null });
    });
  }, 20_000);

  it("M2, check first and lock after (no predicate on the lock): the comment lands on the paired hold", async () => {
    const src = (await deployedSrc("save_comment"))
      .replace(/\n\s*for share;/, ";")
      .replace("v_body := btrim", "perform 1 from public.transactions as t where t.id = save_comment.transaction_id for share;\n  v_body := btrim");
    expect(src).toContain("perform 1 from public.transactions");
    await withFixture(async (f, s1, s2) => {
      const r = await race(s1, s2, pairHold(f), save(f, () => f.hold, "Invented lost note", mutant(src)));
      expect(r.secondWaitedOnFirst).toBe(true);
      expect(r.second.ok, JSON.stringify(r.second)).toBe(true);
      expect(await comments(f)).toEqual({ hold: "Invented lost note", booked: null });
    });
  }, 20_000);

  it("M3, `for key share`: still waits for pair_hold (FOR UPDATE), but not for the sync's expire flip", async () => {
    const src = (await deployedSrc("save_comment")).replace("for share;", "for key share;");
    expect(src).toContain("for key share;");
    await withFixture(async (f, s1, s2) => {
      const r = await race(s1, s2, syncExpireHold(f), save(f, () => f.hold, "Invented note on expiring hold", mutant(src)));
      expect(r.secondWaitedOnFirst).toBe(false);
      expect(r.second.ok).toBe(true);
      expect((await holdState(f)).hold_state).toBe("expired");
      expect(await comments(f)).toEqual({ hold: "Invented note on expiring hold", booked: null });
    });
  }, 20_000);
});
