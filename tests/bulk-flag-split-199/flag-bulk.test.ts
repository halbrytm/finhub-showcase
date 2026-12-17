/** #199 F1 + F3, verifier (Claude). Written from the card's criteria, not from the function body.
 * Invented fixtures only, local database only. Each test restores snapshotPublic and drops its invented
 * users (committed races need real concurrent sessions); the privilege diff runs in a rolled-back transaction. */
import { readFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Sql, TransactionSql } from "postgres";
import { become, becomeOwner, inRolledBackTransaction } from "../rls/support.ts";
import { dropUsers, snapshotPublic } from "../support/real-household.ts";
import { connection, flag, member, pin, row, seed, split, type Fixture } from "../budget-b3a/support.ts";
import { previewBulk, type BulkBudgetData, type BulkRowState } from "../../src/lib/budget/bulk-preview.ts";

type Answer = { flagged: number; skipped: number; skipped_reasons: Record<string, number> };
const MIGRATION = new URL("../../supabase/migrations/20261030170000_budget_flag_bulk.sql", import.meta.url);

let sql: Sql, f: Fixture, restore: () => Promise<void>;
beforeAll(() => { sql = connection(); });
beforeEach(async () => { restore = await snapshotPublic(sql); f = await seed(sql); });
afterEach(async () => {
  if (restore) await restore();
  if (f) await dropUsers(sql, [f.member, f.second, f.outsider]);
});
afterAll(async () => { await sql.end({ timeout: 5 }); });

const uuidArray = (ids: string[]) => `{${ids.join(",")}}`;
async function bulk(tx: TransactionSql, ids: string[]): Promise<Answer> {
  const [r] = await tx`select public.budget_flag_bulk(${uuidArray(ids)}::uuid[]) as r`;
  return r!.r as Answer;
}
async function flags(tx: Sql | TransactionSql, ids: string[]) {
  return (await tx<{ transaction_id: string; part: string | null }[]>`select transaction_id, part
    from public.budget_one_offs where transaction_id = any(${uuidArray(ids)}::uuid[]) order by transaction_id`)
    .map(r => ({ id: r.transaction_id, part: r.part }));
}
async function code(tx: TransactionSql, body: (sp: TransactionSql) => Promise<unknown>): Promise<string | null> {
  try { await tx.savepoint(body); return null; } catch (e) { return (e as { code?: string }).code ?? "no code"; }
}
async function waitForLockWait(pid: number) {
  for (let n = 0; n < 200; n++) {
    const [a] = await sql`select wait_event_type from pg_stat_activity where pid = ${pid}`;
    if (a?.wait_event_type === "Lock") return;
    await new Promise(r => setTimeout(r, 25));
  }
  throw new Error("the bulk write never waited on the split's lock");
}

describe("#199 F1: a bulk one-off flag never flags a row split at the moment of the write", () => {
  it("race: split by the other member while the bulk write waits on the row lock → skipped „podzielona”, no flag on its remainder; the other row is flagged", async () => {
    const racing = await row(sql, f), fine = await row(sql, f);
    let release!: () => void, splitHeld!: () => void, gotPid!: (p: number) => void;
    const gate = new Promise<void>(r => { release = r; });
    const held = new Promise<void>(r => { splitHeld = r; });
    const pid = new Promise<number>(r => { gotPid = r; });
    // The other member's split save: holds the transaction row FOR UPDATE until we release it.
    const splitting = sql.begin(async tx => { await member(tx, f, true); await split(tx, f, racing); splitHeld(); await gate; });
    await held;
    // At this moment (the „preview”) the row is still unsplit for everyone else.
    expect(await sql`select 1 from public.transaction_split_parts where transaction_id = ${racing}`).toHaveLength(0);
    const writing = sql.begin(async tx => {
      await member(tx, f);
      gotPid((await tx`select pg_backend_pid() as p`)[0]!.p as number);
      return bulk(tx, [racing, fine]);
    });
    await waitForLockWait(await pid);
    release();
    await splitting;
    const answer = await writing;
    expect(answer).toEqual({ flagged: 1, skipped: 1, skipped_reasons: { podzielona: 1 } });
    expect(await flags(sql, [racing, fine])).toEqual([{ id: fine, part: null }]);
    expect(await sql`select 1 from public.transaction_split_parts where transaction_id = ${racing}`).toHaveLength(1);
  });

  it("one call, one split row and one fine row: exactly one written, one skipped, counts from the database", async () => {
    const splitRow = await row(sql, f), fine = await row(sql, f);
    await sql.begin(async tx => { await member(tx, f, true); await split(tx, f, splitRow); });
    const answer = await sql.begin(async tx => { await member(tx, f); return bulk(tx, [fine, splitRow]); });
    expect(answer).toEqual({ flagged: 1, skipped: 1, skipped_reasons: { podzielona: 1 } });
    expect(await flags(sql, [splitRow, fine])).toEqual([{ id: fine, part: null }]);
  });

  it("a split row already carrying a remainder flag is skipped and its flag is neither removed nor duplicated", async () => {
    const id = await row(sql, f);
    await sql.begin(async tx => { await member(tx, f); await flag(tx, id); });
    await sql.begin(async tx => { await member(tx, f, true); await split(tx, f, id); });
    const before = await sql`select id, flagged_by, flagged_at from public.budget_one_offs where transaction_id = ${id}`;
    const answer = await sql.begin(async tx => { await member(tx, f); return bulk(tx, [id]); });
    expect(answer).toEqual({ flagged: 0, skipped: 1, skipped_reasons: { podzielona: 1 } });
    expect(await sql`select id, flagged_by, flagged_at from public.budget_one_offs where transaction_id = ${id}`).toEqual(before);
  });

  it("a single budget_flag on a split remainder (and on an extra part) is still allowed", async () => {
    const id = await row(sql, f);
    await sql.begin(async tx => { await member(tx, f, true); await split(tx, f, id); });
    await sql.begin(async tx => { await member(tx, f); await flag(tx, id, null); await flag(tx, id, f.drobneCategory); });
    expect(await sql`select part from public.budget_one_offs where transaction_id = ${id} order by part nulls first`)
      .toEqual([{ part: null }, { part: f.drobneCategory }]);
  });

  it("the same skip reasons as the preview's reasonOf: pinned, uncategorised, outside totals (excluded, own transfer), no plan, no side, poza planem, split", async () => {
    const own = (await sql`insert into public.categories(name,is_own_transfer) values ('Invented 199 own',true) returning id`)[0]!.id as string;
    const outsidePlan = (await sql`insert into public.categories(name) values ('Invented 199 outside plan') returning id`)[0]!.id as string;
    // A new category gets its side rows from categories_budget_add; make this one poza_planem in 2091.
    await sql`update public.budget_category_sides set side = 'poza_planem' where plan_id = ${f.plan} and category_id = ${outsidePlan}`;
    expect(await sql`select side from public.budget_category_sides where plan_id = ${f.plan} and category_id = ${outsidePlan}`)
      .toEqual([{ side: "poza_planem" }]);
    const fine = await row(sql, f), already = await row(sql, f), pinned = await row(sql, f);
    const uncategorised = await row(sql, f, { categoryId: null }), excluded = await row(sql, f, { excluded: true });
    const ownTransfer = await row(sql, f, { categoryId: own });
    const noPlan = await row(sql, f, { date: "2095-03-03" }), noSide = await row(sql, f, { categoryId: f.noSideCategory });
    const pozaPlanem = await row(sql, f, { categoryId: outsidePlan }), splitRow = await row(sql, f);
    await sql.begin(async tx => {
      await member(tx, f);
      await pin(tx, pinned, f.item);
      await flag(tx, already);
      await split(tx, f, splitRow);
    });
    const ids = [fine, already, pinned, uncategorised, excluded, ownTransfer, noPlan, noSide, pozaPlanem, splitRow];
    // The preview as the drawer would see these very rows (field meanings from BulkRowState's own docs).
    const base = { amountMinor: 1234, direction: "DBIT" as const, currency: "PLN", split: false, categoryId: f.category as string | null,
      outside: false, year: 2091, pinnedItemId: null as string | null, flagged: false };
    const rows: BulkRowState[] = [
      { ...base, id: fine }, { ...base, id: already, flagged: true }, { ...base, id: pinned, pinnedItemId: f.item },
      { ...base, id: uncategorised, categoryId: null }, { ...base, id: excluded, outside: true },
      { ...base, id: ownTransfer, categoryId: own, outside: true }, { ...base, id: noPlan, year: 2095 },
      { ...base, id: noSide, categoryId: f.noSideCategory }, { ...base, id: pozaPlanem, categoryId: outsidePlan },
      { ...base, id: splitRow, split: true },
    ];
    // Every plan's sides by year, read from the database as the drawer's loader does.
    const sides: BulkBudgetData["sides"] = {};
    for (const s of await sql<{ year: number; category_id: string; side: string }[]>`select p.year, s.category_id, s.side
        from public.budget_category_sides s join public.budget_plans p on p.id = s.plan_id`) {
      (sides[String(s.year)] ??= {})[s.category_id] = s.side as never;
    }
    expect(sides["2091"]![f.noSideCategory]).toBeUndefined();
    expect(sides["2095"]).toBeUndefined();
    const data: BulkBudgetData = { items: [], rows, sides };
    const preview = previewBulk(data, "flag", null);
    expect(preview.skipped).toEqual({ przypieta: 1, bez_kategorii: 1, poza_sumami: 2, bez_planu: 1, poza_planem: 2, podzielona: 1 });

    const answer = await sql.begin(async tx => { await member(tx, f); return bulk(tx, ids); });
    expect(answer).toEqual({ flagged: preview.writable, skipped: preview.skippedTotal, skipped_reasons: preview.skipped });
    expect((await flags(sql, ids)).map(r => r.id).sort()).toEqual([fine, already].sort());
    // The pin stays a pin: a bulk flag never displaces it.
    expect(await sql`select item_id from public.budget_pins where transaction_id = ${pinned}`).toEqual([{ item_id: f.item }]);

    // budget_pin_bulk skips the rows both rules share (split, piece errors) the same way: same count, same rows written.
    const shared = [fine, uncategorised, excluded, ownTransfer, noSide, pozaPlanem, splitRow];
    const pinAnswer = await inRolledBackTransaction(sql, async tx => {
      await become(tx, "authenticated", f.member);
      return (await tx`select public.budget_pin_bulk(${uuidArray(shared)}::uuid[], ${f.item}) as r`)[0]!.r as { pinned: number; skipped: number };
    });
    const flagAnswer = await inRolledBackTransaction(sql, async tx => { await become(tx, "authenticated", f.member); return bulk(tx, shared); });
    expect(pinAnswer).toEqual({ pinned: 1, skipped: 6 });
    expect({ written: flagAnswer.flagged, skipped: flagAnswer.skipped }).toEqual({ written: pinAnswer.pinned, skipped: pinAnswer.skipped });
  });

  // Adversarial, recorded as a pre-existing finding (not #199's): a category that counts in no total (counts_in_totals=false,
  // #145) is „poza sumami” to the preview (BulkRowState.outside), but guard_budget_piece has no such rule, so the write flags
  // it — measured 2026-10-30 with its draft-plan side 'wydatki'. F1 asks for „the same skip reasons as before”: before #199
  // the bulk flag was budget_flag per row, so the bulk call must do exactly what a single budget_flag does.
  // #181 re-expression (verifier, 2026-10-30): #181 G1 closes that finding — guard_budget_piece now refuses the row with
  // BU014 — so a single budget_flag answers BU014 and the bulk must skip it as „poza sumami”, still exactly alike.
  it("adversarial: a counts-in-no-total row gets exactly what a single budget_flag gives it (#181: BU014 → poza_sumami)", async () => {
    const cash = (await sql`insert into public.categories(name, counts_in_totals) values ('Invented 199 cash', false) returning id`)[0]!.id as string;
    const id = await row(sql, f, { categoryId: cash });
    const single = await inRolledBackTransaction(sql, async tx => {
      await become(tx, "authenticated", f.member);
      return (await code(tx, sp => flag(sp, id))) ?? "flagged";
    });
    const answer = await inRolledBackTransaction(sql, async tx => { await become(tx, "authenticated", f.member); return bulk(tx, [id]); });
    expect(single).toBe("BU014");
    expect(answer).toEqual({ flagged: 0, skipped: 1, skipped_reasons: { poza_sumami: 1 } });
  });

  it("a row the write cannot flag for a reason the preview has no word for (expired hold, vanished id) is still counted as skipped, without a reason", async () => {
    const fine = await row(sql, f), expired = await row(sql, f, { status: "HOLD", holdState: "expired" });
    const vanished = crypto.randomUUID();
    const answer = await sql.begin(async tx => { await member(tx, f); return bulk(tx, [fine, expired, vanished]); });
    expect(answer).toEqual({ flagged: 1, skipped: 2, skipped_reasons: {} });
  });

  it("duplicate ids count once; an empty list writes nothing", async () => {
    const id = await row(sql, f), splitRow = await row(sql, f);
    await sql.begin(async tx => { await member(tx, f, true); await split(tx, f, splitRow); });
    const answer = await sql.begin(async tx => { await member(tx, f); return bulk(tx, [id, id, splitRow, id, splitRow]); });
    expect(answer).toEqual({ flagged: 1, skipped: 1, skipped_reasons: { podzielona: 1 } });
    expect(await flags(sql, [id])).toEqual([{ id, part: null }]);
    expect(await sql.begin(async tx => { await member(tx, f); return bulk(tx, []); })).toEqual({ flagged: 0, skipped: 0, skipped_reasons: {} });
  });

  it("an unexpected error on any row rolls the whole call back: no partial flags", async () => {
    const a = await row(sql, f), b = await row(sql, f);
    const [first, last] = [a, b].sort() as [string, string];
    const outcome = await inRolledBackTransaction(sql, async tx => {
      await tx.unsafe(`create function public.verifier_199_boom() returns trigger language plpgsql as $$
        begin if new.transaction_id = '${last}' then raise exception 'invented failure' using errcode = 'XX000'; end if; return new; end $$`);
      await tx.unsafe(`create trigger verifier_199_boom before insert on public.budget_one_offs
        for each row execute function public.verifier_199_boom()`);
      await become(tx, "authenticated", f.member);
      const failed = await code(tx, sp => bulk(sp, [first, last]));
      await becomeOwner(tx);
      return { failed, left: await flags(tx, [first, last]) };
    });
    expect(outcome).toEqual({ failed: "XX000", left: [] });
  });
});

describe("#199 F1: budget_flag_bulk's caller gate (membership + aal2 first) and privileges", () => {
  it("a non-member, a member at aal1, anon and service_role are refused (42501) and write nothing", async () => {
    const id = await row(sql, f);
    const outcome = await inRolledBackTransaction(sql, async tx => {
      const codes: Record<string, string | null> = {};
      await become(tx, "authenticated", f.outsider); codes.outsider = await code(tx, sp => bulk(sp, [id]));
      await become(tx, "authenticated", f.member, "aal1"); codes.aal1 = await code(tx, sp => bulk(sp, [id]));
      await become(tx, "anon", null); codes.anon = await code(tx, sp => bulk(sp, [id]));
      await become(tx, "service_role", null); codes.service = await code(tx, sp => bulk(sp, [id]));
      await becomeOwner(tx);
      return { codes, left: await flags(tx, [id]) };
    });
    expect(outcome).toEqual({ codes: { outsider: "42501", aal1: "42501", anon: "42501", service: "42501" }, left: [] });
  });

  it("the gate comes before any lock: a refused caller is not made to wait on a row another session holds", async () => {
    const id = await row(sql, f);
    let release!: () => void, locked!: () => void;
    const gate = new Promise<void>(r => { release = r; }), isLocked = new Promise<void>(r => { locked = r; });
    const holder = sql.begin(async tx => { await tx`select 1 from public.transactions where id = ${id} for update`; locked(); await gate; });
    await isLocked;
    try {
      const codes = await inRolledBackTransaction(sql, async tx => {
        await tx`set local lock_timeout = '300ms'`;
        await become(tx, "authenticated", f.outsider);
        const outsider = await code(tx, sp => bulk(sp, [id]));
        await become(tx, "authenticated", f.member, "aal1");
        const aal1 = await code(tx, sp => bulk(sp, [id]));
        // Control: an admitted member does wait on the lock (55P03 under the timeout).
        await become(tx, "authenticated", f.member);
        const admitted = await code(tx, sp => bulk(sp, [id]));
        return { outsider, aal1, admitted };
      });
      expect(codes).toEqual({ outsider: "42501", aal1: "42501", admitted: "55P03" });
    } finally { release(); await holder; }
  });

  it("structural (the brief's „membership + aal2 first”, which RLS makes unobservable for a refused caller): the body's first statement is the gate", async () => {
    const [fn] = await sql<{ body: string }[]>`select prosrc as body from pg_proc where oid = 'public.budget_flag_bulk(uuid[])'::regprocedure`;
    const body = fn!.body;
    const afterBegin = body.replace(/--.*$/gm, "").split(/\bbegin\b/i)[1]!.trim();
    expect(afterBegin).toMatch(/^if not public\.is_household_member\(\) then\s+raise exception [^;]+errcode = '42501';\s+end if;/);
  });

  it("security invoker, empty search_path, EXECUTE for authenticated only (not PUBLIC, anon or service_role)", async () => {
    const [fn] = await sql`select p.prosecdef, p.proconfig, p.proacl::text[] as acl,
        has_function_privilege('anon', p.oid, 'execute') as anon,
        has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
        has_function_privilege('service_role', p.oid, 'execute') as service
      from pg_proc p where p.oid = 'public.budget_flag_bulk(uuid[])'::regprocedure`;
    expect(fn).toEqual({ prosecdef: false, proconfig: ['search_path=""'], acl: ["postgres=X/postgres", "authenticated=X/postgres"],
      anon: false, authenticated: true, service: false });
    // Same shape as its sibling budget_pin_bulk.
    const [sibling] = await sql`select prosecdef, proconfig, proacl::text[] as acl from pg_proc
      where oid = 'public.budget_pin_bulk(uuid[],uuid)'::regprocedure`;
    expect({ prosecdef: fn!.prosecdef, proconfig: fn!.proconfig, acl: fn!.acl }).toEqual(sibling);
  });
});

/** Every privilege-bearing fact in public: function ACL/definer/config, relation ACL + RLS flags, column ACLs, policies. */
const CATALOG = `
select 'fn ' || p.oid::regprocedure::text || ' definer=' || p.prosecdef || ' cfg=' || coalesce(array_to_string(p.proconfig, ';'), '')
       || ' acl=' || coalesce((select string_agg(a::text, ',' order by a::text) from unnest(p.proacl) a), '<default>') as fact
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'
union all
select 'rel ' || c.oid::regclass::text || ' rls=' || c.relrowsecurity || '/' || c.relforcerowsecurity
       || ' acl=' || coalesce((select string_agg(a::text, ',' order by a::text) from unnest(c.relacl) a), '<default>')
  from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('r','v','m','S','p')
union all
select 'col ' || c.oid::regclass::text || '.' || a.attname || ' acl=' || (select string_agg(x::text, ',' order by x::text) from unnest(a.attacl) x)
  from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public' and a.attacl is not null
union all
select 'pol ' || tablename || '.' || policyname || ' ' || permissive || ' ' || cmd || ' ' || array_to_string(roles, ',')
       || ' using=' || coalesce(qual, '') || ' check=' || coalesce(with_check, '')
  from pg_policies where schemaname = 'public'
union all
select 'defacl ' || d.defaclrole::regrole::text || '/' || d.defaclobjtype::text || ' '
       || (select string_agg(a::text, ',' order by a::text) from unnest(d.defaclacl) a)
  from pg_default_acl d
order by 1`;

describe("#199 F3: RLS and privileges unchanged except the new function", () => {
  it("the migration's whole privilege effect, measured before/after in a rolled-back transaction, is the one new function", async () => {
    const migration = readFileSync(MIGRATION, "utf8");
    const diff = await inRolledBackTransaction(sql, async tx => {
      await tx`drop function public.budget_flag_bulk(uuid[])`;
      const before = (await tx.unsafe<{ fact: string }[]>(CATALOG)).map(r => r.fact);
      await tx.unsafe(migration);
      const after = (await tx.unsafe<{ fact: string }[]>(CATALOG)).map(r => r.fact);
      return { removed: before.filter(x => !after.includes(x)), added: after.filter(x => !before.includes(x)), size: before.length };
    });
    expect(diff.size).toBeGreaterThan(100);
    expect(diff.removed).toEqual([]);
    expect(diff.added).toEqual(['fn budget_flag_bulk(uuid[]) definer=false cfg=search_path="" acl=authenticated=X/postgres,postgres=X/postgres']);
    // Re-running the file cannot show a change it made to an object that already had it, so also: every
    // top-level statement in it is about this function alone (no grant, policy or table change elsewhere).
    const outsideBody = migration.replace(/\$\$[\s\S]*?\$\$/g, "$$$$").replace(/--.*$/gm, "");
    const statements = outsideBody.split(";").map(s => s.trim()).filter(Boolean);
    expect(statements).toHaveLength(3);
    for (const s of statements) expect(s).toMatch(/public\.budget_flag_bulk\(/);
  });
});
