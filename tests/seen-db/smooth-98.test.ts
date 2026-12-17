/** #98 AC20–22: independent stored-state/access tests, invented fixtures only. */
import { execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { Sql } from 'postgres';
import { API_URL, attempt, become, becomeOwner, connect, createUser, inRolledBackTransaction, provision, seedHousehold, type Household } from '../rls/support.ts';
// Only Next's cookie plumbing is replaced; the write itself goes to the real local PostgREST.
vi.mock('@/lib/supabase/server', () => ({ createClient: () => { throw Error('Use explicit local test session'); } }));
import { clearOnOpen } from '../../src/lib/seen/clear-on-open.ts';
let sql: Sql;
beforeAll(async () => { sql = await connect(); });
afterAll(async () => { await sql?.end(); });

it('AC21: direct authenticated SQL cannot clear for a forged other user or update clears; #230 permits deleting own fresh mark', async () => {
  await inRolledBackTransaction(sql, async tx => {
    const h = await seedHousehold(tx), b = await createUser(tx, 'invented-other');
    await provision(tx, b);
    await become(tx, 'authenticated', h.memberId);
    await tx`insert into transaction_cleared(user_id,transaction_id) values (${b},${h.transactionId}) on conflict do nothing`;
    expect((await attempt(tx, sp => sp`update transaction_cleared set user_id=${b}`)).code).toBe('42501');
    await becomeOwner(tx);
    expect(await tx`select user_id,transaction_id from transaction_cleared where transaction_id=${h.transactionId}`)
      .toEqual([{ user_id: h.memberId, transaction_id: h.transactionId }]);
    await become(tx, 'authenticated', h.memberId);
    expect((await attempt(tx, sp => sp`delete from transaction_cleared returning transaction_id`)).rows)
      .toEqual([{ transaction_id: h.transactionId }]);
    await becomeOwner(tx);
    expect(await tx`select user_id,transaction_id from transaction_cleared where transaction_id=${h.transactionId}`)
      .toEqual([]);
  });
});

it('AC20/21/22: actual clearOnOpen uses member PostgREST, repeats without logs, logs real denied insert by code only', async () => {
  const status = execFileSync('npx', ['supabase', 'status', '-o', 'env'], { encoding: 'utf8', stdio: ['ignore','pipe','ignore'] });
  const key = (name: string) => { const v = new RegExp(`^${name}="?([^"\\n]+)"?$`, 'm').exec(status)?.[1]; if (!v) throw Error('Missing local test key'); return v; };
  let h: Household | undefined;
  const logs = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    h = await sql.begin(async tx => seedHousehold(tx));
    const encode = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
    const claims = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: h.memberId, role: 'authenticated', aal: 'aal2', exp: Math.floor(Date.now()/1000)+300 })}`;
    const jwt = `${claims}.${createHmac('sha256',key('JWT_SECRET')).update(claims).digest('base64url')}`;
    const client = createClient(API_URL, key('PUBLISHABLE_KEY'), { accessToken: async () => jwt, auth: { persistSession: false } });
    await clearOnOpen(h.transactionId, client);
    expect(await sql`select user_id from transaction_cleared where transaction_id=${h.transactionId}`).toEqual([{ user_id: h.memberId }]);
    const [before] = await sql`select cleared_at from transaction_cleared where transaction_id=${h.transactionId}`;
    await clearOnOpen(h.transactionId, client);
    expect(await sql`select cleared_at from transaction_cleared where transaction_id=${h.transactionId}`).toEqual([before]);
    expect(logs).not.toHaveBeenCalled();
    await sql`delete from transaction_cleared where transaction_id=${h.transactionId}`;
    await sql`revoke insert on transaction_cleared from authenticated`;
    try {
      await expect(clearOnOpen(h.transactionId, client)).resolves.toBeUndefined();
      expect(await sql`select user_id from transaction_cleared where transaction_id=${h.transactionId}`).toHaveLength(0);
      expect(logs.mock.calls).toEqual([['transaction_cleared on open failed', '42501']]);
    } finally { await sql`grant insert on transaction_cleared to authenticated`; }
  } finally {
    logs.mockRestore();
    if (h) {
      await sql`delete from transactions where id=${h.transactionId}`;
      await sql`delete from merchant_categories where id=${h.merchantCategoryId}`;
      await sql`delete from categories where id=${h.categoryId}`;
      await sql`delete from balances where id=${h.balanceId}`;
      await sql`delete from raw_payloads where id=${h.rawPayloadId}`;
      await sql`delete from accounts where id=${h.accountId}`;
      await sql`delete from connection_accesses where connection_id=${h.connectionId}`;
      await sql`delete from bank_connections where id=${h.connectionId}`;
      await sql`delete from sync_runs where id=${h.syncRunId}`;
      await sql`delete from activity_log where entity_id in ${sql([h.transactionId,h.categoryId,h.accountId,h.connectionId,h.rawPayloadId,h.merchantCategoryId,h.balanceId,h.syncRunId])}`;
      await sql`delete from auth.users where id in (${h.memberId},${h.outsiderId})`;
    }
  }
}, 30_000);
