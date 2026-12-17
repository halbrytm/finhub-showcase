/** AC73 says "whichever writer" with no owner exemption. This test uses ordinary SQL, never disables a guard.
 * Fixtures must be committed for two connections to share them. finally explicitly removes every invented row. */
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Sql } from 'postgres';
import { connect } from '../rls/support.ts';
import { add, fixture, save, type Fixture } from './support.ts';
let sql: Sql;
beforeAll(async () => { sql=await connect(); });
afterAll(async () => { if(sql) await sql.end({timeout:5}); });

it('AC73: concurrent owner writers cannot commit a comment during another writer’s deferred deletion COMMIT', async () => {
  let f: Fixture | undefined, commentId: string | undefined;
  try {
    f = await sql.begin(async tx => {
      const row=await fixture(tx); await save(tx,row);
      // Test-only scheduling barrier, alphabetically AFTER the real guard. It changes no data and
      // does not replace/disable the implementation. Both writers retain INITIALLY DEFERRED checks.
      await tx.unsafe(`create function private.verifier_pause_after_part_guard() returns trigger
        language plpgsql set search_path='' as $$ begin
        if old.transaction_id::text = current_setting('finhub.verifier_pause_transaction',true) then
          perform pg_advisory_xact_lock(613093337);
        end if; return null; end $$`);
      await tx.unsafe(`create constraint trigger zzzz_verifier_after_part_guard
        after delete on public.transaction_split_parts deferrable initially deferred
        for each row execute function private.verifier_pause_after_part_guard()`);
      return row;
    });
    const h=f;
    let deletion: Promise<unknown> | undefined;
    try {
      await sql.begin(async gate => {
        await gate`select pg_advisory_xact_lock(613093337)`;
        deletion=sql.begin(async tx => {
          await tx`select set_config('finhub.verifier_pause_transaction',${h.transactionId},true)`;
          await tx`delete from public.transaction_split_parts where transaction_id=${h.transactionId}`;
          // No SET CONSTRAINTS: COMMIT runs the real guard, then waits at the test-only barrier.
        });
        const deadline=Date.now()+3000;
        while (!(await gate`select exists(select 1 from pg_locks where locktype='advisory'
          and classid=0 and objid=613093337 and not granted) as waiting`)[0]!.waiting) {
          if(Date.now()>deadline) throw Error('delete did not reach the post-guard commit barrier');
          await new Promise(resolve => setTimeout(resolve,10));
        }
        try {
          commentId=await sql.begin(async tx => {
            await tx`set local lock_timeout='1s'`;
            const row=await add(tx,h,h.part,'Concurrent invented comment'); return row.id;
          });
        } catch(error) {
          // A correct guard may serialize/refuse this writer instead of allowing it to commit.
          expect(['23514','55P03']).toContain((error as {code?:string}).code);
        }
      }); // releases the scheduling barrier, so deletion can finish its COMMIT
    } finally { if(deletion) await deletion; }
    const dangling = await sql`select c.id from public.transaction_part_comments c
      where c.transaction_id=${h.transactionId} and not exists
        (select 1 from public.transaction_split_parts p where p.transaction_id=c.transaction_id and (c.part is null or p.category_id=c.part))`;
    expect(dangling, 'AC73: committed part comment must have a committed part').toEqual([]);
  } finally {
    if(f) {
      const h=f;
      await sql.begin(async tx => {
        await tx.unsafe('drop trigger if exists zzzz_verifier_after_part_guard on public.transaction_split_parts');
        await tx.unsafe('drop function if exists private.verifier_pause_after_part_guard()');
        await tx`delete from public.transactions where id in (${h.transactionId},${h.booked})`;
        await tx`delete from public.balances where account_id=${h.accountId}`;
        await tx`delete from public.merchant_categories where id=${h.merchantCategoryId}`;
        await tx`delete from public.raw_payloads where connection_id=${h.connectionId}`;
        await tx`delete from public.accounts where connection_id=${h.connectionId}`;
        await tx`delete from public.bank_connections where id=${h.connectionId}`;
        await tx`delete from public.sync_runs where id=${h.syncRunId}`;
        await tx`delete from public.categories where id in (${h.categoryId},${h.part},${h.next},${h.last})`;
        await tx`delete from public.member_seen where user_id in (${h.memberId},${h.b},${h.outsiderId})`;
        await tx`delete from public.household_members where user_id in (${h.memberId},${h.b})`;
        await tx`delete from auth.users where id in (${h.memberId},${h.b},${h.outsiderId})`;
        await tx`delete from public.activity_log where actor in (${h.memberId},${h.b})
          or entity_id in (${h.transactionId},${h.booked},${h.categoryId},${h.part},${h.next},${h.last},${h.merchantCategoryId},${commentId ?? ''})`;
      });
    }
  }
});
