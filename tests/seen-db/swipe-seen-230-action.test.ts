/** HM4 server outcomes over real local PostgREST. Only Next cookie plumbing is mocked. */
import { execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { Sql } from 'postgres';
import { API_URL, connect, seedHousehold, type Household } from '../rls/support.ts';
import { SAVE_FAILED } from '../../src/lib/transakcje/outcome.ts';
const session = vi.hoisted(() => ({ client: null as SupabaseClient | null }));
vi.mock('@/lib/supabase/server', () => ({ createClient: () => session.client }));
import { performMarkSeen, performUndoSeen } from '../../src/lib/seen/swipe.ts';
let sql: Sql, h: Household;
beforeAll(async () => {
  sql = await connect();
  const status = execFileSync('npx', ['supabase', 'status', '-o', 'env'], { encoding: 'utf8', stdio: ['ignore','pipe','ignore'] });
  const key = (name: string) => {
    const value = new RegExp(`^${name}="?([^"\\n]+)"?$`, 'm').exec(status)?.[1];
    if (!value) throw new Error('Missing local test key');
    return value;
  };
  h = await sql.begin(tx => seedHousehold(tx));
  await sql`insert into household_members(user_id) values (${h.outsiderId})`;
  const encode = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const claims = `${encode({ alg:'HS256', typ:'JWT' })}.${encode({ sub:h.memberId, role:'authenticated', aal:'aal2', exp:Math.floor(Date.now()/1000)+600 })}`;
  const jwt = `${claims}.${createHmac('sha256',key('JWT_SECRET')).update(claims).digest('base64url')}`;
  session.client = createClient(API_URL, key('PUBLISHABLE_KEY'), { accessToken:async () => jwt, auth:{ persistSession:false } });
});
afterAll(async () => {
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
    await sql`delete from activity_log where entity_id in ${sql(Object.values(h))}`;
    await sql`delete from auth.users where id in (${h.memberId},${h.outsiderId})`;
  }
  await sql?.end();
});

it('#230 mark returns its exact token, never replaces an existing details mark, and undo preserves other member', async () => {
  const input = { transactionId:h.transactionId };
  await sql`insert into transaction_cleared(user_id,transaction_id) values (${h.outsiderId},${h.transactionId})`;
  const mark = await performMarkSeen(input);
  expect(mark).toMatchObject({ ok:true, token:expect.any(String) });
  if (!mark.ok || !mark.token) throw new Error('Missing swipe token');
  expect(await performMarkSeen(input)).toEqual({ ok:true, token:null });
  // The original token must still undo the first mark, even after a duplicate insert.
  expect(await performUndoSeen({ ...input, token:mark.token })).toEqual({ ok:true });
  expect(await sql`select user_id from transaction_cleared where transaction_id=${h.transactionId}`)
    .toEqual([{ user_id:h.outsiderId }]);
});

// Brief, adversarial: "Undo after the mark was already removed, or twice: no error shown, no other row
// touched." Whether an error is SHOWN is the screen's business (tests/e2e/transakcje.spec.ts, #230 HM4
// adversarial); here the server side: a repeat neither throws nor touches any other row.
it('#230 adversarial: undo twice touches no other row and never throws', async () => {
  const logs = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const mark = await performMarkSeen({ transactionId:h.transactionId });
    if (!mark.ok || !mark.token) throw new Error('Missing swipe token');
    const input = { transactionId:h.transactionId, token:mark.token };
    expect(await performUndoSeen(input)).toEqual({ ok:true });
    const before = await sql`select user_id::text, transaction_id::text, cleared_at::text from transaction_cleared order by 1,2`;
    const second = await performUndoSeen(input);
    expect(typeof second.ok).toBe('boolean');
    expect(await sql`select user_id::text, transaction_id::text, cleared_at::text from transaction_cleared order by 1,2`).toEqual(before);
    // The other member's mark from the first test is among those untouched.
    expect(before).toEqual(expect.arrayContaining([expect.objectContaining({ user_id:h.outsiderId })]));
  } finally { logs.mockRestore(); }
});

it('#230 failed mark write reports the existing Polish save failure', async () => {
  const logs = vi.spyOn(console, 'error').mockImplementation(() => {});
  await sql`revoke insert on transaction_cleared from authenticated`;
  try {
    expect(await performMarkSeen({ transactionId:h.transactionId })).toEqual({ ok:false, error:SAVE_FAILED });
    expect(logs.mock.calls).toEqual([['transaction_cleared on swipe failed','42501']]);
  } finally { await sql`grant insert on transaction_cleared to authenticated`; logs.mockRestore(); }
});

it('#230 malformed and empty input is refused without throwing', async () => {
  for (const input of [null, undefined, {}, '', [], { transactionId:'not-a-uuid' }]) {
    expect(await performMarkSeen(input)).toEqual({ ok:false, error:SAVE_FAILED });
    expect(await performUndoSeen(input)).toEqual({ ok:false, error:SAVE_FAILED });
  }
  for (const token of ['', null, 7, 'invented date']) {
    expect(await performUndoSeen({ transactionId:h.transactionId, token })).toEqual({ ok:false, error:SAVE_FAILED });
  }
});
