import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { connect, dropUsers, realUser, snapshotPublic, type RealUser } from '../support/real-household.ts';
const state = vi.hoisted(() => ({ client: null as unknown }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => state.client }));
import { performUnlock } from '@/lib/month-lock/closing';
const sql = connect();
let member: RealUser;
let restore: () => Promise<void>;
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Warsaw', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const newest = new Date(`${today.slice(0, 7)}-01T12:00:00Z`); newest.setUTCMonth(newest.getUTCMonth() - 1);
const older = new Date(newest); older.setUTCMonth(older.getUTCMonth() - 2);
const month = older.toISOString().slice(0, 7);
const other = newest.toISOString().slice(0, 7);
beforeAll(async () => {
  restore = await snapshotPublic(sql);
  member = await realUser(sql, { member: true, totp: true });
  state.client = member.client;
}, 60_000);
afterAll(async () => {
  try { if (restore) await restore(); }
  finally { if (member) await dropUsers(sql, [member.id]); await sql.end(); }
});
describe('list 4 AC35 unlock write boundary', () => {
  it('unlocks exactly the requested older banner month, leaves newer closure untouched, duplicate request is harmless', async () => {
    await sql`insert into public.closed_months (month, closed_by) values (${`${month}-01`}, ${member.id}), (${`${other}-01`}, ${member.id})`;
    expect(await performUnlock({ month })).toEqual({ ok: true });
    expect(await sql`select month from public.closed_months where month = ${`${month}-01`}`).toHaveLength(0);
    expect(await sql`select month from public.closed_months where month = ${`${other}-01`}`).toHaveLength(1);
    expect(await performUnlock({ month })).toEqual({ ok: true });
    expect(await sql`select month from public.closed_months where month = ${`${other}-01`}`).toHaveLength(1);
    for (const input of [null, {}, { month: '' }, { month: '   ' }, { month: `${month}-01` }]) {
      expect((await performUnlock(input)).ok).toBe(false);
      expect(await sql`select month from public.closed_months where month = ${`${other}-01`}`).toHaveLength(1);
    }
  });
});
