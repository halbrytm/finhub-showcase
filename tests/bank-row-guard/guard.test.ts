/** Task 21: the decision in the brief, independently exercised at the SQL boundary.
 * Invented fixtures only. Each test, including its functions and DDL, rolls back. */
import postgres, { type Sql, type TransactionSql } from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { attempt, become, becomeOwner, DB_URL, inRolledBackTransaction, seedHousehold } from "../rls/support.ts";

let db: Sql;
beforeAll(() => {
  const database = process.env.FINHUB_GUARD_TEST_DB ?? "postgres";
  if (!["postgres", "guard_21_mutation"].includes(database)) throw new Error("Local test DB only");
  db = postgres(DB_URL.replace(/postgres$/, database), { prepare: false, onnotice: () => {} });
});
afterAll(async () => { await db?.end({ timeout: 5 }); });
async function fixture(tx: TransactionSql) {
  const h = await seedHousehold(tx);
  const [account] = await tx`insert into public.accounts(name,currency,kind,own_number,display_name)
    values('Invented upload','PLN','savings','PL11111111111111111111111111','Invented upload') returning id`;
  const [upload] = await tx`insert into public.account_uploads(account_id,uploaded_by,rows_added,rows_present,
    newest_booking_date,oldest_resolved_date,balance_minor,balance_as_of,file)
    values(${account!.id},${h.memberId},1,0,'2026-02-03','2026-02-03',500,'2026-02-03',decode('41','hex')) returning id`;
  const [row] = await tx`insert into public.transactions(origin,account_id,entry_reference,booking_date,
    transaction_date_resolved,status,amount_minor,currency,direction,upload_id)
    values('upload',${account!.id},'invented-upload','2026-02-03','2026-02-03','BOOK',12345,'PLN','DBIT',${upload!.id}) returning id`;
  return { ...h, uploadAccount: account!.id as string, upload: upload!.id as string, uploadRow: row!.id as string };
}
// Deliberately explicit: a schema addition must force the verifier to add its own attack.
const pinned: Record<string, string> = {
  id: "gen_random_uuid()", account_id: "gen_random_uuid()", entry_reference: "'changed'",
  booking_date: "date '2026-02-04'", transaction_date: "date '2026-02-04'", value_date: "date '2026-02-04'",
  transaction_date_resolved: "date '2026-02-04'", status: "'HOLD'", amount_minor: "999", currency: "'EUR'",
  direction: "'CRDT'", description_raw: "'Changed prose'", merchant_display: "'Changed merchant'",
  merchant_key: "'CHANGED'", operation_type: "'Changed operation'", raw_payload_id: "gen_random_uuid()",
  merchant_source: "'counterparty'", origin: "'manual'", created_by: "gen_random_uuid()", hold_state: "'expired'",
  paired_with: "gen_random_uuid()", inserted_at: "timestamptz '2001-01-01T00:00:00Z'", upload_id: "gen_random_uuid()",
  counterparty_number: "'PL22222222222222222222222222'",
};
describe("bank-row-guard — imported data belongs to its importer", () => {
  it("enumerates every pinned column independently of the guard", async () => {
    const columns = await db`select column_name from information_schema.columns where table_schema='public' and table_name='transactions'`;
    expect(columns.map(r => r.column_name).sort()).toEqual([...Object.keys(pinned), 'category_id', 'category_source', 'excluded_from_totals'].sort());
  });
  for (const origin of ['bank', 'upload'] as const) {
    for (const [column, expression] of Object.entries(pinned)) {
      it(`${origin}: refuses changing pinned ${column} before any other trigger can hide it`, async () => {
        await inRolledBackTransaction(db, async tx => {
          const h = await fixture(tx);
          const id = origin === 'bank' ? h.transactionId : h.uploadRow;
          const [before] = await tx`select to_jsonb(t) as row from public.transactions t where id=${id}`;
          await become(tx, 'authenticated', h.memberId);
          const outcome = await attempt(tx, sp => sp.unsafe(`update public.transactions set ${column}=${expression} where id=$1 returning id`, [id]));
          expect(outcome.code, outcome.message ?? column).toBe('42501');
          await becomeOwner(tx);
          expect((await tx`select to_jsonb(t) as row from public.transactions t where id=${id}`)[0]).toEqual(before);
        });
      });
    }
    it(`${origin}: permits category fields, exclusion and a no-op, but refuses DELETE`, async () => {
      await inRolledBackTransaction(db, async tx => {
        const h = await fixture(tx), id = origin === 'bank' ? h.transactionId : h.uploadRow;
        await become(tx, 'authenticated', h.memberId);
        expect(await tx`update public.transactions set category_id=${h.categoryId},category_source='manual' where id=${id} returning category_id`).toMatchObject([{category_id:h.categoryId}]);
        expect(await tx`update public.transactions set excluded_from_totals=true where id=${id} returning excluded_from_totals`).toEqual([{excluded_from_totals:true}]);
        expect(await tx`update public.transactions set amount_minor=amount_minor where id=${id} returning id`).toHaveLength(1);
        expect((await attempt(tx, sp => sp`delete from public.transactions where id=${id} returning id`)).code).toBe('42501');
      });
    });
  }
  it("allows manual create/edit/delete and refuses manual-to-imported origin flips", async () => {
    await inRolledBackTransaction(db, async tx => {
      const h = await fixture(tx);
      await become(tx,'authenticated',h.memberId);
      const [cash] = await tx`insert into public.transactions(origin,transaction_date_resolved,status,amount_minor,currency,direction,category_id,category_source)
        values('manual','2026-02-03','BOOK',100,'PLN','DBIT',${h.categoryId},'manual') returning id`;
      expect(await tx`update public.transactions set amount_minor=101,direction='CRDT',merchant_display='Invented edit',transaction_date_resolved='2026-02-04' where id=${cash!.id} returning id`).toHaveLength(1);
      for (const origin of ['bank','upload']) expect((await attempt(tx, sp => sp`update public.transactions set origin=${origin} where id=${cash!.id} returning id`)).code).toBe('42501');
      expect(await tx`delete from public.transactions where id=${cash!.id} returning id`).toHaveLength(1);
    });
  });
  it("refuses bank INSERT even with a conflict; upload INSERT requires a disconnected account", async () => {
    await inRolledBackTransaction(db, async tx => {
      const h = await fixture(tx);
      await become(tx,'authenticated',h.memberId);
      const bank = await attempt(tx, sp => sp`insert into public.transactions(account_id,entry_reference,booking_date,transaction_date_resolved,status,amount_minor,currency,direction,raw_payload_id)
        values(${h.accountId},'new-bank','2026-02-03','2026-02-03','BOOK',100,'PLN','DBIT',${h.rawPayloadId}) on conflict do nothing returning id`);
      expect(bank.code).toBe('42501');
      for (const account of [h.accountId,h.uploadAccount]) {
        const result = await attempt(tx, sp => sp`insert into public.transactions(origin,account_id,entry_reference,booking_date,transaction_date_resolved,status,amount_minor,currency,direction,upload_id)
          values('upload',${account},'new-upload','2026-02-03','2026-02-03','BOOK',100,'PLN','DBIT',${h.upload}) returning id`);
        expect(result.refused).toBe(account === h.accountId);
        if (account === h.accountId) expect(result.code).toBe('42501');
        else expect(result.rowCount).toBe(1);
      }
    });
  });
  it("forged JWT role and all known finhub markers confer no authority", async () => {
    await inRolledBackTransaction(db, async tx => {
      const h = await fixture(tx);
      await become(tx,'authenticated',h.memberId);
      await tx`select set_config('request.jwt.claims',${JSON.stringify({sub:h.memberId,role:'service_role',aal:'aal2'})},true)`;
      for (const name of ['source','pair_hold','split_save','split_save_request','split_before','pair_removal','pair_carry']) await tx`select set_config(${`finhub.${name}`},${h.transactionId},true)`;
      expect((await attempt(tx, sp => sp`update public.transactions set amount_minor=999 where id=${h.transactionId} returning id`)).code).toBe('42501');
      expect((await attempt(tx, sp => sp`update public.transactions set transaction_date_resolved='2001-01-01' where id=${h.uploadRow} returning id`)).code).toBe('42501');
    });
  });
  it("authenticated-owned definer stays constrained; owner definer and trusted roles retain imported writes", async () => {
    await inRolledBackTransaction(db, async tx => {
      const h = await fixture(tx);
      // Fixture-only authority to assign a definer to authenticated; rolled back.
      await tx`grant create on schema public to authenticated`;
      for (const [name, owner] of [['test_guard_member','authenticated'],['test_guard_owner','postgres']] as const) {
        await tx.unsafe(`create function public.${name}(target uuid) returns void language sql security definer set search_path='' as $$ update public.transactions set description_raw='Invented definer edit' where id=target $$`);
        await tx.unsafe(`alter function public.${name}(uuid) owner to ${owner}`);
      }
      await tx`revoke create on schema public from authenticated`;
      await become(tx,'authenticated',h.memberId);
      expect((await attempt(tx, sp => sp`select public.test_guard_member(${h.transactionId})`)).code).toBe('42501');
      await tx`select public.test_guard_owner(${h.transactionId})`;
      expect(await tx`select description_raw from public.transactions where id=${h.transactionId}`).toEqual([{description_raw:'Invented definer edit'}]);
      await becomeOwner(tx);
      for (const role of ['service_role','postgres'] as const) {
        if (role === 'service_role') await become(tx,role,null);
        for (const id of [h.transactionId,h.uploadRow]) expect(await tx`update public.transactions set description_raw=${role} where id=${id} returning id`).toHaveLength(1);
        const [row] = await tx`insert into public.transactions(account_id,entry_reference,booking_date,transaction_date_resolved,status,amount_minor,currency,direction,raw_payload_id)
          values(${h.accountId},${role},'2026-02-03','2026-02-03','BOOK',100,'PLN','DBIT',${h.rawPayloadId})
          on conflict(account_id,entry_reference) do update set amount_minor=excluded.amount_minor returning id`;
        expect(await tx`delete from public.transactions where id=${row!.id} returning id`).toHaveLength(1);
        await becomeOwner(tx);
      }
    });
  });
});

it("bank-row-guard — every cross-origin conversion, including a valid bank-to-cash rewrite, is refused", async () => {
  await inRolledBackTransaction(db, async tx => {
    const h = await fixture(tx);
    await become(tx,'authenticated',h.memberId);
    for (const [id, origin] of [[h.transactionId,'upload'],[h.uploadRow,'bank']] as const) {
      expect((await attempt(tx, sp => sp`update public.transactions set origin=${origin} where id=${id} returning id`)).code).toBe('42501');
    }
    expect((await attempt(tx, sp => sp`update public.transactions set origin='manual', account_id=null,
      entry_reference=null, raw_payload_id=null, booking_date=null, merchant_key=null, merchant_source=null,
      description_raw=null, operation_type=null, category_id=${h.categoryId}, category_source='manual'
      where id=${h.transactionId} returning id`)).code).toBe('42501');
  });
});
for (const role of ['service_role','postgres'] as const) it(`bank-row-guard — ${role} can delete both imported origins`, async () => {
  await inRolledBackTransaction(db, async tx => {
    const h = await fixture(tx);
    if (role === 'service_role') await become(tx,role,null);
    expect(await tx`delete from public.transactions where id in (${h.transactionId},${h.uploadRow}) returning id`).toHaveLength(2);
  });
});
it("bank-row-guard — nullable data cannot be cleared; mixed allowed/forbidden writes are atomic", async () => {
  await inRolledBackTransaction(db, async tx => {
    const h = await fixture(tx);
    await tx`update public.transactions set description_raw='Invented immutable prose' where id=${h.uploadRow}`;
    await become(tx,'authenticated',h.memberId);
    expect((await attempt(tx, sp => sp`update public.transactions set description_raw=null, excluded_from_totals=true
      where id in (${h.transactionId},${h.uploadRow}) returning id`)).code).toBe('42501');
    expect(await tx`select excluded_from_totals from public.transactions where id in (${h.transactionId},${h.uploadRow})`).toEqual([{excluded_from_totals:false},{excluded_from_totals:false}]);
  });
});
it("bank-row-guard — a newly added imported field is pinned without a guard amendment", async () => {
  await inRolledBackTransaction(db, async tx => {
    await tx`alter table public.transactions add column verifier_future_field text`;
    const h = await fixture(tx);
    await become(tx,'authenticated',h.memberId);
    for (const id of [h.transactionId,h.uploadRow]) expect((await attempt(tx, sp => sp`update public.transactions
      set verifier_future_field='Forged new field' where id=${id} returning id`)).code).toBe('42501');
  });
});
it("bank-row-guard — trigger entry point grants no direct execution or definer authority", async () => {
  const [fn] = await db`select p.prosecdef, p.proconfig,
    has_function_privilege('authenticated',p.oid,'execute') as member,
    has_function_privilege('anon',p.oid,'execute') as anon,
    has_function_privilege('service_role',p.oid,'execute') as service,
    exists(select 1 from aclexplode(p.proacl) a where a.grantee=0 and a.privilege_type='EXECUTE') as public
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname='guard_transactions_imported_data'`;
  expect(fn).toMatchObject({prosecdef:false,member:false,anon:false,service:false,public:false});
  expect(fn!.proconfig).toContain('search_path=""');
});
