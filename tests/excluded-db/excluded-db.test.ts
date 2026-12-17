/** Independent checks of job 2 AC2, AC25, AC26 and hold visibility. Invented rows only. */
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Sql, TransactionSql } from "postgres";
import { attempt, become, becomeOwner, connect, createUser, inRolledBackTransaction, provision, seedHousehold } from "../rls/support.ts";

let sql: Sql;
beforeAll(async () => { sql = await connect(); });
afterAll(async () => { if (sql) await sql.end({ timeout: 5 }); });

async function logs(tx: TransactionSql, id: string) {
  return tx<{ actor: string; source: string; field: string; old_value: boolean; new_value: boolean }[]>`
    select actor, source, field, old_value, new_value from public.activity_log
    where entity = 'transaction' and entity_id = ${id} and field = 'excluded_from_totals' order by id`;
}

it("AC25/AC2: on and off log exactly once each and clear only the acting member", async () => {
  await inRolledBackTransaction(sql, async tx => {
    const h = await seedHousehold(tx);
    const other = await createUser(tx, "other"); await provision(tx, other);
    await become(tx, "authenticated", h.memberId);
    expect((await tx<{ set_excluded: boolean }[]>`select public.set_excluded(${h.transactionId}, true)`)[0]?.set_excluded).toBe(true);
    await becomeOwner(tx);
    expect(await logs(tx, h.transactionId)).toEqual([{ actor: h.memberId, source: "manual", field: "excluded_from_totals", old_value: false, new_value: true }]);
    expect((await tx`select user_id from public.transaction_cleared where transaction_id = ${h.transactionId}`).map(x => x["user_id"])).toEqual([h.memberId]);
    await become(tx, "authenticated", other);
    expect((await tx<{ set_excluded: boolean }[]>`select public.set_excluded(${h.transactionId}, false)`)[0]?.set_excluded).toBe(false);
    await becomeOwner(tx);
    expect(await logs(tx, h.transactionId)).toEqual([
      { actor: h.memberId, source: "manual", field: "excluded_from_totals", old_value: false, new_value: true },
      { actor: other, source: "manual", field: "excluded_from_totals", old_value: true, new_value: false },
    ]);
    expect((await tx`select user_id from public.transaction_cleared where transaction_id = ${h.transactionId} order by user_id`).map(x => x["user_id"])).toEqual([h.memberId, other].sort());
  });
});

it("soft close AC1: a closed-month change works by RPC and direct update; same-value call has no effect", async () => {
  await inRolledBackTransaction(sql, async tx => {
    const h = await seedHousehold(tx);
    await tx`insert into public.closed_months (month, closed_by) values ('2026-02-01', ${h.memberId})`;
    await become(tx, "authenticated", h.memberId);
    const rpc = await attempt(tx, sp => sp`select public.set_excluded(${h.transactionId}, true)`);
    const direct = await attempt(tx, sp => sp`update public.transactions set excluded_from_totals = true where id = ${h.transactionId}`);
    expect(rpc.refused, rpc.message ?? "").toBe(false);
    expect(direct.refused, direct.message ?? "").toBe(false);
    expect((await tx<{ set_excluded: boolean }[]>`select public.set_excluded(${h.transactionId}, false)`)[0]?.set_excluded).toBe(false);
    await becomeOwner(tx);
    expect(await logs(tx, h.transactionId)).toEqual([
      { actor: h.memberId, source: "manual", field: "excluded_from_totals", old_value: false, new_value: true },
      { actor: h.memberId, source: "manual", field: "excluded_from_totals", old_value: true, new_value: false },
    ]);
    expect(await tx`select * from public.transaction_cleared where transaction_id = ${h.transactionId}`).toHaveLength(1);
  });
});

it("no-op claim: a closed cash row's same-value exclusion is not refused, logged or cleared", async () => {
  await inRolledBackTransaction(sql, async tx => {
    const h = await seedHousehold(tx);
    const [cash] = await tx<{ id: string }[]>`insert into public.transactions
      (origin, status, currency, transaction_date_resolved, amount_minor, direction, merchant_display,
       category_id, category_source, created_by)
      values ('manual', 'BOOK', 'PLN', '2026-02-03', 456, 'DBIT', 'Invented cash no-op',
        ${h.categoryId}, 'manual', ${h.memberId}) returning id`;
    await tx`insert into public.closed_months (month, closed_by) values ('2026-02-01', ${h.memberId})`;
    await become(tx, "authenticated", h.memberId);
    const same = await attempt(tx, sp => sp`select public.set_excluded(${cash!.id}, false) as value`);
    expect(same.refused, same.message ?? "").toBe(false);
    expect(same.rows[0]?.["value"]).toBe(false);
    await becomeOwner(tx);
    expect(await logs(tx, cash!.id)).toHaveLength(0);
    expect(await tx`select * from public.transaction_cleared where transaction_id = ${cash!.id}`).toHaveLength(0);
  });
});

it("§9/access: missing, null, non-member and paired/expired holds cannot be switched; pending can", async () => {
  await inRolledBackTransaction(sql, async tx => {
    const h = await seedHousehold(tx);
    const hold = async () => (await tx<{ id: string }[]>`insert into public.transactions
      (account_id, entry_reference, transaction_date_resolved, status, amount_minor, currency, direction, raw_payload_id)
      values (${h.accountId}, ${crypto.randomUUID()}, '2026-02-03', 'HOLD', 123, 'PLN', 'DBIT', ${h.rawPayloadId}) returning id`)[0]!.id;
    const pending = await hold();
    const expired = await hold();
    const paired = await hold();
    await tx`update public.transactions set hold_state = 'expired' where id = ${expired}`;
    await tx`update public.transactions set hold_state = 'paired', paired_with = ${h.transactionId} where id = ${paired}`;
    await become(tx, "authenticated", h.outsiderId);
    expect((await attempt(tx, sp => sp`select public.set_excluded(${h.transactionId}, true)`)).refused).toBe(true);
    await become(tx, "authenticated", h.memberId);
    for (const id of [crypto.randomUUID(), expired, paired]) {
      expect((await attempt(tx, sp => sp`select public.set_excluded(${id}, true)`)).refused, id).toBe(true);
    }
    expect((await attempt(tx, sp => sp`select public.set_excluded(null, true)`)).refused).toBe(true);
    expect((await attempt(tx, sp => sp`select public.set_excluded(${pending}, null)`)).refused).toBe(true);
    expect((await tx<{ set_excluded: boolean }[]>`select public.set_excluded(${pending}, true)`)[0]?.set_excluded).toBe(true);
  });
});
