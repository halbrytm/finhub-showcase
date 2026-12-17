/** ED 1.1 independent database verification. Invented fixtures, always rolled back. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type postgres from "postgres";
import type { Sql, TransactionSql } from "postgres";
import { attempt, become, becomeOwner, connect, createUser, inRolledBackTransaction, provision } from "../rls/support.ts";

let sql: Sql;
beforeAll(async () => { sql = await connect(); });
afterAll(async () => { await sql?.end({ timeout: 5 }); });
const X = "2026-01-15", Y = "2026-01-20";
type State = { amount_minor: number; note: string | null } | null;
type Change = { as_of: string; before: State; after: State };
const state = (amount_minor: number, note: string | null): State => ({ amount_minor, note });
const change = (as_of: string, before: State, after: State): Change => ({ as_of, before, after });
async function fixture(tx: TransactionSql) {
  const a = await createUser(tx, "ed220-a"), b = await createUser(tx, "ed220-b");
  const outsider = await createUser(tx, "ed220-outsider");
  await provision(tx, a); await provision(tx, b);
  await become(tx, "authenticated", a);
  const [item] = await tx`select public.add_manual_item('Invented ED220', 'konta', 100, ${X}, 'source') as id`;
  return { id: item!.id as string, a, b, outsider };
}
const rows = (tx: TransactionSql, id: string) => tx`
  select as_of::text, amount_minor::int, note from public.manual_balances where item_id = ${id} order by as_of`;
const save = async (tx: TransactionSql, id: string, date: string, amount: number, note: string | null) => {
  const [r] = await tx`select public.save_manual_balance(${id}, ${date}, ${amount}, ${note}) as changes`;
  return r!.changes as Change[];
};
const edit = async (tx: TransactionSql, id: string, from: string, to: string, amount = 300, note: string | null = "edited", expected: State = null) => {
  const [r] = await tx`select public.edit_manual_balance(${id}, ${from}, ${to}, ${amount}, ${note}, ${tx.json(expected)}) as changes`;
  return r!.changes as Change[];
};
const del = async (tx: TransactionSql, id: string, date = X) => {
  const [r] = await tx`select public.delete_manual_balance(${id}, ${date}) as changes`;
  return r!.changes as Change[];
};
const restore = (tx: TransactionSql, id: string, changes: unknown) => tx`
  select public.restore_manual_balances(${id}, ${tx.json(changes as postgres.JSONValue)})`;
const logs = (tx: TransactionSql, id: string) => tx`
  select action, field, actor, old_value, new_value from public.activity_log
  where entity = 'manual_balance' and (old_value->>'item_id' = ${id} or new_value->>'item_id' = ${id}
    or entity_id in (select id::text from public.manual_balances where item_id = ${id})) order by id`;

// Expectations below are derived from ED3/4/5a/8 and ED15–18: every touched date returns its exact
// old/new amount and note, and feeding that very result back restores all original dates.
for (const action of ["add", "replace", "same-date", "move-empty", "move-existing", "delete"] as const) {
  it(`ED3/4/5a/8/15–18: ${action} returns exact changes and restores all dates`, async () => {
    await inRolledBackTransaction(sql, async tx => {
      const { id, b } = await fixture(tx);
      if (action === "move-existing") await save(tx, id, Y, 200, null);
      const before = await rows(tx, id);
      let changes: Change[];
      let expected: Change[];
      if (action === "add") {
        changes = await save(tx, id, Y, 300, "  added  ");
        expected = [change(Y, null, state(300, "added"))];
      } else if (action === "replace") {
        changes = await save(tx, id, X, 300, " edited ");
        expected = [change(X, state(100, "source"), state(300, "edited"))];
      } else if (action === "same-date") {
        changes = await edit(tx, id, X, X, 300, " edited ");
        expected = [change(X, state(100, "source"), state(300, "edited"))];
      } else if (action === "delete") {
        changes = await del(tx, id);
        expected = [change(X, state(100, "source"), null)];
      } else {
        const target = action === "move-existing" ? state(200, null) : null;
        changes = await edit(tx, id, X, Y, 300, " edited ", target);
        expected = [change(X, state(100, "source"), null), change(Y, target, state(300, "edited"))];
      }
      expect(changes).toEqual(expected);
      for (const c of changes) {
        const current = (await rows(tx, id)).find(r => r.as_of === c.as_of);
        expect(current ? state(current.amount_minor, current.note) : null).toEqual(c.after);
      }
      if (["same-date", "replace"].includes(action)) expect(await rows(tx, id)).toHaveLength(1);
      if (action.startsWith("move")) expect(await rows(tx, id)).toEqual([{ as_of: Y, amount_minor: 300, note: "edited" }]);
      // Undo by the other member is allowed and re-authors insert/update writes (§6).
      await become(tx, "authenticated", b);
      await restore(tx, id, changes);
      expect(await rows(tx, id)).toEqual(before);
      const authors = await tx`select entered_by from public.manual_balances where item_id = ${id} and as_of in ${tx(changes.map(c => c.as_of))}`;
      expect(authors.every(r => r.entered_by === b)).toBe(true);
      const afterUndo = await rows(tx, id);
      const replay = await attempt(tx, sp => restore(sp, id, changes));
      expect(replay.code).toBe("MB010");
      expect(await rows(tx, id)).toEqual(afterUndo);
    });
  });
}

describe("ED5/ED5c — confirmation compares the target's current state", () => {
  for (const expected of [null, state(199, "target"), state(200, "wrong note"), state(200, null)]) {
    it(`refuses mismatching target ${JSON.stringify(expected)} without changing either date or log`, async () => {
      await inRolledBackTransaction(sql, async tx => {
        const { id } = await fixture(tx);
        await save(tx, id, Y, 200, "target");
        const before = await rows(tx, id), logBefore = await logs(tx, id);
        expect((await attempt(tx, sp => edit(sp, id, X, Y, 300, "edited", expected).then(() => []))).code).toBe("MB011");
        expect(await rows(tx, id)).toEqual(before); expect(await logs(tx, id)).toEqual(logBefore);
      });
    });
  }
  it("refuses a target another member saved after it was shown, including note-only change", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const { id, a, b } = await fixture(tx);
      await save(tx, id, Y, 200, null);
      await become(tx, "authenticated", b); await save(tx, id, Y, 200, "changed");
      await become(tx, "authenticated", a);
      const before = await rows(tx, id);
      expect((await attempt(tx, sp => edit(sp, id, X, Y, 300, null, state(200, null)).then(() => []))).code).toBe("MB011");
      expect(await rows(tx, id)).toEqual(before);
    });
  });
  it("SQL NULL and JSON null both mean an empty target; canonical whitespace agrees with stored notes", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const { id } = await fixture(tx);
      const [r] = await tx`select public.edit_manual_balance(${id}, ${X}, ${Y}, 300, null, NULL::jsonb) as changes`;
      expect(r!.changes).toEqual([change(X, state(100, "source"), null), change(Y, null, state(300, null))]);
      await restore(tx, id, r!.changes);
      await save(tx, id, Y, 200, "target");
      const c = await edit(tx, id, X, Y, 300, null, state(200, " \ttarget\n "));
      expect(c[1]!.before).toEqual(state(200, "target"));
    });
  });
});

for (const targetExists of [false, true]) {
  for (const [amount, note, code] of [[-1, "bad", "MB004"], [300, "x".repeat(81), "MB006"]] as const) {
    it(`ED5b: second write ${code}, target exists=${targetExists}, rolls back removal and logs`, async () => {
      await inRolledBackTransaction(sql, async tx => {
        const { id } = await fixture(tx);
        if (targetExists) await save(tx, id, Y, 200, null);
        const before = await rows(tx, id), logBefore = await logs(tx, id);
        expect((await attempt(tx, sp => edit(sp, id, X, Y, amount, note, targetExists ? state(200, null) : null).then(() => []))).code).toBe(code);
        expect(await rows(tx, id)).toEqual(before); expect(await logs(tx, id)).toEqual(logBefore);
      });
    });
  }
}

it("ED8–10/13: deletes the only entry in a closed month, retains active selectable item, logs its whole old row exactly once", async () => {
  await inRolledBackTransaction(sql, async tx => {
    const { id, a } = await fixture(tx);
    const [old] = await tx`select to_jsonb(b) as value from public.manual_balances b where item_id = ${id}`;
    await becomeOwner(tx);
    await tx`insert into public.closed_months(month, closed_by) values ('2026-01-01', ${a}) on conflict do nothing`;
    await become(tx, "authenticated", a);
    expect(await del(tx, id)).toEqual([change(X, state(100, "source"), null)]);
    expect(await rows(tx, id)).toEqual([]);
    expect(await tx`select archived_at from public.manual_items where id = ${id}`).toEqual([{ archived_at: null }]);
    const deleted = (await logs(tx, id)).filter(r => r.action === "delete");
    expect(deleted).toHaveLength(1);
    expect(deleted[0]).toEqual({ action: "delete", field: null, actor: a, old_value: old!.value, new_value: null });
    expect(deleted[0]!.old_value).toMatchObject({ item_id: id, as_of: X, amount_minor: 100, note: "source", entered_by: a });
    expect((await attempt(tx, sp => del(sp, id).then(() => []))).code).toBe("MB009");
    expect((await attempt(tx, sp => edit(sp, id, X, Y).then(() => []))).code).toBe("MB009");
  });
});

it("ED11: outsider/aal1/anon cannot call any write RPC or remove an entry directly", async () => {
  await inRolledBackTransaction(sql, async tx => {
    const { id, a, outsider } = await fixture(tx);
    for (const [role, uid, aal] of [["authenticated", outsider, "aal2"], ["authenticated", a, "aal1"], ["anon", null, "aal2"]] as const) {
      await become(tx, role, uid, aal);
      for (const call of [
        (sp: TransactionSql) => sp`select public.delete_manual_balance(${id}, ${X})`,
        (sp: TransactionSql) => sp`select public.edit_manual_balance(${id}, ${X}, ${Y}, 200, null, null)`,
        (sp: TransactionSql) => sp`select public.restore_manual_balances(${id}, '[]'::jsonb)`,
        (sp: TransactionSql) => sp`select public.save_manual_balance(${id}, ${X}, 200, null)`,
      ]) expect((await attempt(tx, call)).code).toBe("42501");
      const direct = await attempt(tx, sp => sp`delete from public.manual_balances where item_id = ${id} returning *`);
      if (role === "anon") expect(direct.code).toBe("42501"); else { expect(direct.refused).toBe(false); expect(direct.rowCount).toBe(0); }
      await becomeOwner(tx);
      expect(await rows(tx, id)).toEqual([{ as_of: X, amount_minor: 100, note: "source" }]);
    }
  });
});

it("ED12: archived entry refuses member delete MB008 but permits postgres repair delete", async () => {
  await inRolledBackTransaction(sql, async tx => {
    const { id } = await fixture(tx);
    await tx`select public.archive_manual_item(${id})`;
    const before = await rows(tx, id);
    expect((await attempt(tx, sp => del(sp, id).then(() => []))).code).toBe("MB008");
    expect((await attempt(tx, sp => sp`delete from public.manual_balances where item_id = ${id}`)).code).toBe("MB008");
    expect(await rows(tx, id)).toEqual(before);
    await becomeOwner(tx); await tx`delete from public.manual_balances where item_id = ${id}`;
    expect(await rows(tx, id)).toEqual([]);
  });
});

for (const changedDate of [X, Y]) for (const later of ["save", "edit", "delete", "insert"] as const) {
  it(`ED19: later ${later} at ${changedDate} refuses undo atomically at BOTH touched dates`, async () => {
    await inRolledBackTransaction(sql, async tx => {
      const { id, a, b } = await fixture(tx);
      const c = await edit(tx, id, X, Y);
      await become(tx, "authenticated", b);
      if (changedDate === X) await save(tx, id, X, 400, "interloper");
      if (later === "save") await save(tx, id, changedDate, 500, "later save");
      if (later === "edit") await edit(tx, id, changedDate, changedDate, 501, "later edit");
      if (later === "delete") {
        await del(tx, id, changedDate);
        // The source was empty immediately after the action: a final empty source is not a
        // changed state, so leave a different row there for the state-based ED19 comparison.
        if (changedDate === X) await save(tx, id, X, 502, "new source");
      }
      if (later === "insert") {
        if (changedDate === Y) await del(tx, id, Y);
        else await del(tx, id, X);
        await tx`insert into public.manual_balances(item_id, as_of, amount_minor, note) values (${id}, ${changedDate}, 503, 'direct insert')`;
      }
      await become(tx, "authenticated", a);
      const before = await rows(tx, id), logBefore = await logs(tx, id);
      expect((await attempt(tx, sp => restore(sp, id, c))).code).toBe("MB010");
      expect(await rows(tx, id)).toEqual(before); expect(await logs(tx, id)).toEqual(logBefore);
    });
  });
}

for (const action of ["add", "replace", "delete", "move"] as const) {
  it(`ED20: undo ${action} logs ordinary insert/update/delete with caller`, async () => {
    await inRolledBackTransaction(sql, async tx => {
      const { id, b } = await fixture(tx);
      const c = action === "add" ? await save(tx, id, Y, 200, null)
        : action === "replace" ? await save(tx, id, X, 200, "replacement")
        : action === "delete" ? await del(tx, id) : await edit(tx, id, X, Y);
      const [marker] = await tx`select coalesce(max(id), 0)::text as id from public.activity_log`;
      await become(tx, "authenticated", b); await restore(tx, id, c);
      const undoLogs = await tx`select action, field, actor from public.activity_log where id > ${marker!.id}::bigint order by id`;
      const expected = action === "add" ? [["delete", null]] : action === "delete" ? [["insert", null]]
        : action === "replace" ? [["update", "amount_minor"], ["update", "note"]] : [["insert", null], ["delete", null]];
      expect(undoLogs.map(r => [r.action, r.field])).toEqual(expected);
      expect(undoLogs.every(r => r.actor === b)).toBe(true);
    });
  });
}

for (const action of ["save", "delete", "move"] as const) {
  it(`ED21a: archive after ${action} refuses undo MB008 with no partial changes`, async () => {
    await inRolledBackTransaction(sql, async tx => {
      const { id } = await fixture(tx);
      const c = action === "save" ? await save(tx, id, Y, 200, null) : action === "delete" ? await del(tx, id) : await edit(tx, id, X, Y);
      await tx`select public.archive_manual_item(${id})`;
      const before = await rows(tx, id), logBefore = await logs(tx, id);
      expect((await attempt(tx, sp => restore(sp, id, c))).code).toBe("MB008");
      expect(await rows(tx, id)).toEqual(before); expect(await logs(tx, id)).toEqual(logBefore);
    });
  });
}

const valid = change(X, state(100, "source"), state(100, "source"));
const malformed: unknown[] = [null, {}, "bad", [null], [{ before: null, after: null }],
  [{ as_of: X, after: null }], [{ as_of: X, before: null }],
  [valid, valid], [{ ...valid, as_of: "2026-02-30" }], [{ ...valid, as_of: "yesterday" }],
  [{ ...valid, before: state(-1, null) }], [{ ...valid, before: state(1.5, null) }],
  [{ ...valid, after: { amount_minor: 100 } , before: { note: null } }],
  [{ ...valid, before: { amount_minor: 100, note: 12 } }],
  // Valid first write followed by invalid input still must store nothing.
  [change(X, null, state(100, "source")), { ...valid, as_of: Y, before: state(-1, null) }],
];
for (const [i, input] of malformed.entries()) {
  it(`malformed restore ${i}: 22023, no rows or logs written`, async () => {
    await inRolledBackTransaction(sql, async tx => {
      const { id } = await fixture(tx);
      const before = await rows(tx, id), logBefore = await logs(tx, id);
      expect((await attempt(tx, sp => restore(sp, id, input))).code).toBe("22023");
      expect(await rows(tx, id)).toEqual(before); expect(await logs(tx, id)).toEqual(logBefore);
    });
  });
}

it("restore SQL NULL is malformed; empty array is a no-op; missing note means null in a state", async () => {
  await inRolledBackTransaction(sql, async tx => {
    const { id } = await fixture(tx);
    expect((await attempt(tx, sp => sp`select public.restore_manual_balances(${id}, NULL::jsonb)`)).code).toBe("22023");
    const before = await rows(tx, id);
    await restore(tx, id, []); expect(await rows(tx, id)).toEqual(before);
    await save(tx, id, Y, 200, null);
    const [r] = await tx`select public.manual_balance_state('{"amount_minor":200}'::jsonb) as state`;
    expect(r!.state).toEqual(state(200, null));
  });
});

it("unchanged behaviour: RPCs are invokers, authenticated-only (no PUBLIC/anon execute); helper is pure and cannot leak rows", async () => {
  const names = ["save_manual_balance", "edit_manual_balance", "delete_manual_balance", "restore_manual_balances", "manual_balance_state"];
  const functions = await sql`select p.proname, p.prosecdef,
    has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
    has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
    exists(select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0 and a.privilege_type = 'EXECUTE') as public_exec
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname in ${sql(names)} order by p.proname`;
  expect(functions).toHaveLength(5);
  for (const f of functions) expect(f).toMatchObject({ prosecdef: false, auth_exec: true, anon_exec: false, public_exec: false });
  await inRolledBackTransaction(sql, async tx => {
    const { id, outsider } = await fixture(tx);
    const before = await rows(tx, id), logBefore = await logs(tx, id);
    await become(tx, "authenticated", outsider);
    const [r] = await tx`select public.manual_balance_state(NULL::jsonb) as sql_null,
      public.manual_balance_state('null'::jsonb) as json_null,
      public.manual_balance_state('{"amount_minor":123,"note":" invented "}'::jsonb) as own_input`;
    expect(r).toEqual({ sql_null: null, json_null: null, own_input: state(123, "invented") });
    expect(await rows(tx, id)).toEqual([]);
    await becomeOwner(tx); expect(await rows(tx, id)).toEqual(before); expect(await logs(tx, id)).toEqual(logBefore);
  });
});

for (const action of ["save", "same-date edit"] as const) {
  it(`§8: Cofnij after a no-op ${action} still refuses the second call with MB010`, async () => {
    await inRolledBackTransaction(sql, async tx => {
      const { id } = await fixture(tx);
      const c = action === "save" ? await save(tx, id, X, 100, "source") : await edit(tx, id, X, X, 100, "source");
      expect(c).toEqual([change(X, state(100, "source"), state(100, "source"))]);
      await restore(tx, id, c);
      const beforeReplay = await rows(tx, id);
      const second = await attempt(tx, sp => restore(sp, id, c));
      // /cto, 2026-10-31: after a no-op action, before = after, so a replayed Cofnij cannot be told from the first
      // one by state (§7's fixed interface). It may be accepted or refused (MB010); either way it must change no
      // entry. §8's „second call → MB010” assumes the first undo changed something; ED19 is what binds here.
      expect([null, "MB010"]).toContain(second.code);
      expect(await rows(tx, id)).toEqual(beforeReplay);
    });
  });
}
