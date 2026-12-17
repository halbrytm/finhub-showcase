/** Job 2 step 2.1 verification. Invented fixtures; every test rolls back. */
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Sql, TransactionSql } from "postgres";
import {
  attempt, become, becomeOwner, connect, createUser, inRolledBackTransaction,
  insertTransaction, provision, seedHousehold,
} from "../rls/support.ts";

let sql: Sql;
beforeAll(async () => { sql = await connect(); }, 30_000);
afterAll(async () => { if (sql) await sql.end({ timeout: 5 }); });

async function comment(tx: TransactionSql, id: string) {
  const [row] = await tx<{ body: string; updated_by: string; updated_at: Date }[]>`
    select body, updated_by, updated_at from public.transaction_comments where transaction_id = ${id}`;
  return row;
}
async function log(tx: TransactionSql, id: string) {
  return tx<{ actor: string | null; at: Date; action: string; field: string | null;
    old_value: unknown; new_value: unknown; source: string }[]>`
    select actor, at, action, field, old_value, new_value, source from public.activity_log
    where entity = 'comment' and entity_id = ${id} order by id`;
}
async function cleared(tx: TransactionSql, id: string) {
  return tx<{ user_id: string }[]>`select user_id from public.transaction_cleared
    where transaction_id = ${id} order by user_id`;
}
// #180 S3 re-expression: a save carries the version the member saw; these tests model a current
// screen, so the version is the stored one as of this statement (null when there is no comment).
async function save(tx: TransactionSql, id: string, body: string) {
  return tx`select public.save_comment(${id}::uuid, ${body},
    (select c.updated_at from public.transaction_comments as c where c.transaction_id = ${id}::uuid)) as saved`;
}
async function cash(tx: TransactionSql, categoryId: string) {
  const [row] = await tx<{ id: string }[]>`insert into public.transactions
    (origin, transaction_date_resolved, status, amount_minor, currency, direction,
     category_id, category_source, merchant_display)
    values ('manual', '2026-02-04', 'BOOK', 123, 'PLN', 'DBIT', ${categoryId},
      'manual', 'Imaginary cash') returning id`;
  return row!.id;
}

it("AC18: delete and whitespace-only save leave no comment", async () => {
  await inRolledBackTransaction(sql, async tx => {
    const h = await seedHousehold(tx);
    await become(tx, "authenticated", h.memberId);
    await save(tx, h.transactionId, "First note");
    expect((await tx`select public.delete_comment(${h.transactionId}::uuid) as deleted`)[0]?.deleted).toBe(true);
    expect(await comment(tx, h.transactionId)).toBeUndefined();
    await save(tx, h.transactionId, "Second note");
    expect((await save(tx, h.transactionId, " \t\r\n "))[0]?.saved).toBeNull();
    expect(await comment(tx, h.transactionId)).toBeUndefined();
    expect((await tx`select public.delete_comment(${h.transactionId}::uuid) as deleted`)[0]?.deleted).toBe(false);
  });
});

it("AC19: create, change, and delete log actor, time, old/new text and manual source", async () => {
  await inRolledBackTransaction(sql, async tx => {
    const h = await seedHousehold(tx);
    await become(tx, "authenticated", h.memberId);
    await save(tx, h.transactionId, "Alpha");
    await save(tx, h.transactionId, "Beta");
    await tx`select public.delete_comment(${h.transactionId}::uuid)`;
    const entries = await log(tx, h.transactionId);
    expect(entries.map(e => [e.action, e.field])).toEqual([
      ["insert", null], ["update", "body"], ["delete", null],
    ]);
    for (const entry of entries) {
      expect(entry.actor).toBe(h.memberId);
      expect(entry.at).toBeInstanceOf(Date);
      expect(entry.source).toBe("manual");
    }
    expect(entries[0]?.old_value).toBeNull();
    expect(entries[0]?.new_value).toMatchObject({ body: "Alpha" });
    expect(entries[1]?.old_value).toBe("Alpha");
    expect(entries[1]?.new_value).toBe("Beta");
    expect(entries[2]?.old_value).toMatchObject({ body: "Beta" });
    expect(entries[2]?.new_value).toBeNull();
  });
});

it("AC19 and §8: deleting another member's cash row cascades and logs that deleter", async () => {
  await inRolledBackTransaction(sql, async tx => {
    const h = await seedHousehold(tx);
    const other = await createUser(tx, "cash-deleter"); await provision(tx, other);
    await become(tx, "authenticated", h.memberId);
    const id = await cash(tx, h.categoryId);
    await save(tx, id, "Cash note");
    await become(tx, "authenticated", other);
    await tx`delete from public.transactions where id = ${id}`;
    await becomeOwner(tx);
    expect(await comment(tx, id)).toBeUndefined();
    const entries = await log(tx, id);
    expect(entries.map(e => e.action)).toEqual(["insert", "delete"]);
    expect(entries[1]).toMatchObject({ actor: other, source: "manual", old_value: { body: "Cash note" }, new_value: null });
    expect(entries[1]?.at).toBeInstanceOf(Date);
  });
});

// Job 2 AC20's rule (an error, never a truncation; counted after trimming) at CZĘŚCI AC66/AC67's 2000 (§4.7).
it("AC20 / CZĘŚCI AC66, AC67: 2000 trimmed Unicode characters save; 2001 fail without truncation or new log", async () => {
  await inRolledBackTransaction(sql, async tx => {
    const h = await seedHousehold(tx);
    await become(tx, "authenticated", h.memberId);
    const max = "ą".repeat(2000);
    await save(tx, h.transactionId, ` \t${max}\r\n`);
    expect((await comment(tx, h.transactionId))?.body).toBe(max);
    const over = await attempt(tx, sp => save(sp, h.transactionId, "ż".repeat(2001)));
    expect(over.refused).toBe(true);
    expect(over.code).toBe("23514");
    expect((await comment(tx, h.transactionId))?.body).toBe(max);
    expect(await log(tx, h.transactionId)).toHaveLength(1);
  });
});

it("CZĘŚCI AC66: a comment between the old 500 and the new 2000 saves, from empty and as a change", async () => {
  await inRolledBackTransaction(sql, async tx => {
    const h = await seedHousehold(tx);
    await become(tx, "authenticated", h.memberId);
    await save(tx, h.transactionId, "x".repeat(501));
    expect((await comment(tx, h.transactionId))?.body).toHaveLength(501);
    await save(tx, h.transactionId, "y".repeat(1999));
    expect((await comment(tx, h.transactionId))?.body).toBe("y".repeat(1999));
    // Whitespace beyond the limit does not count: 2000 code points padded with 50 spaces each side save.
    await save(tx, h.transactionId, `${" ".repeat(50)}${"🪙".repeat(2000)}${" ".repeat(50)}`);
    expect((await comment(tx, h.transactionId))?.body).toBe("🪙".repeat(2000));
  });
});

it("CZĘŚCI AC67: the limit is the table's own, so a direct insert or update past 2000 is refused too", async () => {
  await inRolledBackTransaction(sql, async tx => {
    const h = await seedHousehold(tx);
    await become(tx, "authenticated", h.memberId);
    const direct = await attempt(tx, sp => sp`insert into public.transaction_comments (transaction_id, body)
      values (${h.transactionId}, ${"q".repeat(2001)})`);
    expect(direct.refused).toBe(true);
    expect(direct.code).toBe("23514");
    await save(tx, h.transactionId, "Invented short note");
    const grow = await attempt(tx, sp => sp`update public.transaction_comments set body = ${"q".repeat(2001)}
      where transaction_id = ${h.transactionId}`);
    expect(grow.refused).toBe(true);
    expect((await comment(tx, h.transactionId))?.body).toBe("Invented short note");
    // Even as postgres (no RLS, no RPC) the stored column cannot hold 2001.
    await becomeOwner(tx);
    const owner = await attempt(tx, sp => sp`update public.transaction_comments set body = ${"q".repeat(2001)}
      where transaction_id = ${h.transactionId}`);
    expect(owner.refused).toBe(true);
    const [check] = await tx<{ def: string }[]>`select pg_get_constraintdef(c.oid) as def from pg_constraint c
      where c.conrelid = 'public.transaction_comments'::regclass and c.contype = 'c' and pg_get_constraintdef(c.oid) like '%char_length(body)%'`;
    expect(check?.def).toMatch(/2000/);
    expect(check?.def).not.toMatch(/\b500\b/);
  });
});

it("AC2: create, change, delete clear only the acting member; service_role clears nobody", async () => {
  await inRolledBackTransaction(sql, async tx => {
    const h = await seedHousehold(tx);
    const other = await createUser(tx, "second-member"); await provision(tx, other);
    const a = h.transactionId;
    const b = await insertTransaction(tx, h.accountId, h.rawPayloadId);
    const c = await insertTransaction(tx, h.accountId, h.rawPayloadId);
    const d = await insertTransaction(tx, h.accountId, h.rawPayloadId);
    await become(tx, "authenticated", h.memberId);
    await save(tx, a, "Created");
    await save(tx, b, "Before");
    await save(tx, c, "Delete me");
    await becomeOwner(tx);
    await tx`delete from public.transaction_cleared where transaction_id in (${b}, ${c})`;
    await become(tx, "authenticated", other);
    await save(tx, b, "After");
    await tx`select public.delete_comment(${c}::uuid)`;
    await becomeOwner(tx);
    expect((await cleared(tx, a)).map(r => r.user_id)).toEqual([h.memberId]);
    expect((await cleared(tx, b)).map(r => r.user_id)).toEqual([other]);
    expect((await cleared(tx, c)).map(r => r.user_id)).toEqual([other]);
    await become(tx, "service_role", null);
    await tx`insert into public.transaction_comments (transaction_id, body, updated_by)
      values (${d}, 'Service note', ${h.memberId})`;
    await becomeOwner(tx);
    expect(await cleared(tx, d)).toEqual([]);
  });
});

it("AC16/S7: a member may save, update and delete a closed-month comment", async () => {
  await inRolledBackTransaction(sql, async tx => {
    const h = await seedHousehold(tx);
    await become(tx, "authenticated", h.memberId);
    await tx`insert into public.closed_months (month) values ('2026-02-01')`;
    await save(tx, h.transactionId, "In a closed month");
    await save(tx, h.transactionId, "Changed in a closed month");
    expect((await comment(tx, h.transactionId))?.body).toBe("Changed in a closed month");
    await tx`select public.delete_comment(${h.transactionId}::uuid)`;
    expect(await comment(tx, h.transactionId)).toBeUndefined();
  });
});

it("§6.5: one comment per transaction, author forced, timestamp refreshed; member cannot move id", async () => {
  await inRolledBackTransaction(sql, async tx => {
    const h = await seedHousehold(tx);
    const other = await createUser(tx, "other-author"); await provision(tx, other);
    const destination = await insertTransaction(tx, h.accountId, h.rawPayloadId);
    await become(tx, "authenticated", h.memberId);
    await tx`insert into public.transaction_comments (transaction_id, body, updated_by, updated_at)
      values (${h.transactionId}, 'Initial', ${other}, '2000-01-01')`;
    expect((await comment(tx, h.transactionId))?.updated_by).toBe(h.memberId);
    const duplicate = await attempt(tx, sp => sp`insert into public.transaction_comments
      (transaction_id, body) values (${h.transactionId}, 'Duplicate')`);
    expect(duplicate.refused).toBe(true);
    await become(tx, "authenticated", other);
    await tx`update public.transaction_comments set body = 'Changed', updated_by = ${h.memberId}
      where transaction_id = ${h.transactionId}`;
    expect(await comment(tx, h.transactionId)).toMatchObject({ body: "Changed", updated_by: other });
    expect((await comment(tx, h.transactionId))!.updated_at.getTime()).toBeGreaterThan(new Date("2000-01-01").getTime());
    const moved = await attempt(tx, sp => sp`update public.transaction_comments
      set transaction_id = ${destination} where transaction_id = ${h.transactionId}`);
    expect(moved.refused).toBe(true);
    expect(moved.code).toBe("42501");
    expect((await comment(tx, h.transactionId))?.body).toBe("Changed");
    await become(tx, "service_role", null);
    await tx`update public.transaction_comments set transaction_id = ${destination}
      where transaction_id = ${h.transactionId}`;
    expect(await comment(tx, h.transactionId)).toBeUndefined();
    expect((await comment(tx, destination))?.body).toBe("Changed");
  });
});

it("§6.5: nonmember, aal1 and anon cannot read or write comments", async () => {
  await inRolledBackTransaction(sql, async tx => {
    const h = await seedHousehold(tx);
    await become(tx, "authenticated", h.memberId);
    await save(tx, h.transactionId, "Private note");
    await becomeOwner(tx);
    const spare = await insertTransaction(tx, h.accountId, h.rawPayloadId);
    for (const [role, user, aal] of [
      ["authenticated", h.outsiderId, "aal2"],
      ["authenticated", h.memberId, "aal1"],
      ["anon", null, "aal2"],
    ] as const) {
      await become(tx, role, user, aal);
      const read = await attempt(tx, sp => sp`select * from public.transaction_comments where transaction_id = ${h.transactionId}`);
      expect(read.refused || read.rows.length === 0).toBe(true);
      const write = await attempt(tx, sp => save(sp, h.transactionId, "Intrusion"));
      expect(write.refused || write.rows.every(r => r.saved === null)).toBe(true);
      const rpcDelete = await attempt(tx, sp => sp`select public.delete_comment(${h.transactionId}::uuid) as deleted`);
      expect(rpcDelete.refused || rpcDelete.rows.every(r => r.deleted === false)).toBe(true);
      const direct = await attempt(tx, sp => sp`update public.transaction_comments set body = 'Intrusion'
        where transaction_id = ${h.transactionId}`);
      expect(direct.refused || direct.rowCount === 0).toBe(true);
      const inserted = await attempt(tx, sp => sp`insert into public.transaction_comments
        (transaction_id, body) values (${spare}, 'Intrusion')`);
      expect(inserted.refused || inserted.rowCount === 0).toBe(true);
      const deleted = await attempt(tx, sp => sp`delete from public.transaction_comments
        where transaction_id = ${h.transactionId}`);
      expect(deleted.refused || deleted.rowCount === 0).toBe(true);
      await becomeOwner(tx);
      expect((await comment(tx, h.transactionId))?.body).toBe("Private note");
      expect(await comment(tx, spare)).toBeUndefined();
    }
  });
});

it("§9: pending hold accepts a comment; paired, expired, and nonexistent ids are refused", async () => {
  await inRolledBackTransaction(sql, async tx => {
    const h = await seedHousehold(tx);
    const [pending] = await tx<{ id: string }[]>`insert into public.transactions
      (account_id, entry_reference, transaction_date, transaction_date_resolved,
       status, amount_minor, currency, direction, raw_payload_id)
      values (${h.accountId}, ${crypto.randomUUID()}, '2026-02-03', '2026-02-03',
        'HOLD', 123, 'PLN', 'DBIT', ${h.rawPayloadId}) returning id`;
    const [expired] = await tx<{ id: string }[]>`insert into public.transactions
      (account_id, entry_reference, transaction_date, transaction_date_resolved,
       status, amount_minor, currency, direction, raw_payload_id)
      values (${h.accountId}, ${crypto.randomUUID()}, '2026-02-03', '2026-02-03',
        'HOLD', 123, 'PLN', 'DBIT', ${h.rawPayloadId}) returning id`;
    await tx`update public.transactions set hold_state = 'expired' where id = ${expired!.id}`;
    const booked = await insertTransaction(tx, h.accountId, h.rawPayloadId);
    await become(tx, "service_role", null);
    await tx`select public.pair_hold(${pending!.id}::uuid, ${booked}::uuid)`;
    await become(tx, "authenticated", h.memberId);
    for (const id of [pending!.id, expired!.id, crypto.randomUUID()]) {
      const result = await attempt(tx, sp => save(sp, id, "Not visible"));
      expect(result.refused).toBe(true);
    }
    await becomeOwner(tx); // Sync/owner creates the hold; member only comments.
    const [fresh] = await tx<{ id: string }[]>`insert into public.transactions
      (account_id, entry_reference, transaction_date, transaction_date_resolved,
       status, amount_minor, currency, direction, raw_payload_id)
      values (${h.accountId}, ${crypto.randomUUID()}, '2026-02-03', '2026-02-03',
        'HOLD', 123, 'PLN', 'DBIT', ${h.rawPayloadId}) returning id`;
    await become(tx, "authenticated", h.memberId);
    await save(tx, fresh!.id, "Pending note");
    expect((await comment(tx, fresh!.id))?.body).toBe("Pending note");
  });
});

it("adversarial: saving identical text produces no extra field-level change log", async () => {
  await inRolledBackTransaction(sql, async tx => {
    const h = await seedHousehold(tx);
    await become(tx, "authenticated", h.memberId);
    await save(tx, h.transactionId, "Identical");
    await save(tx, h.transactionId, "Identical");
    expect(await log(tx, h.transactionId)).toHaveLength(1);
  });
});
