/** Invented screen fixtures shared by SE2's database tests and the existing screen specs. */
import type { Sql } from 'postgres';
import type { StoredConnectionOutcome } from '../../supabase/functions/_shared/health/syncRunParts.ts';
export interface ScreenBank { id: string; accounts: { id: string; uid: string; kind: string }[] }
export async function clearSyncScreens(sql: Sql) {
  await sql`truncate public.bank_connections, public.accounts, public.sync_runs, public.connection_accesses, public.balances cascade`;
}
export async function screenBank(sql: Sql, name: string, last: string | null, kinds = ['current', 'card'], consent = '2030-01-01T00:00:00Z'): Promise<ScreenBank> {
  const [c] = await sql<{ id: string }[]>`insert into public.bank_connections
    (institution_name, eb_session_id, status, consent_valid_until, last_successful_sync_at)
    values (${name}, ${`invented-${crypto.randomUUID()}`}, 'active', ${consent}, ${last}) returning id`;
  const bank: ScreenBank = { id: c!.id, accounts: [] };
  for (const [index, kind] of kinds.entries()) {
    const uid = `invented-${crypto.randomUUID()}`;
    const [a] = await sql<{ id: string }[]>`insert into public.accounts (connection_id, eb_account_uid, name, kind, currency)
      values (${bank.id}, ${uid}, ${`Invented ${index}`}, ${kind}, 'PLN') returning id`;
    bank.accounts.push({ id: a!.id, uid, kind });
    await sql`insert into public.balances (account_id, balance_type, amount_minor, currency, reference_date)
      values (${a!.id}, 'ITAV', 10000, 'PLN', null)`;
    if (kind === 'card') await sql`insert into public.balances (account_id, balance_type, amount_minor, currency, reference_date)
      values (${a!.id}, 'ITBD', 15000, 'PLN', null)`;
  }
  return bank;
}
export function screenOutcome(bank: ScreenBank, failures: { error_code: string; endpoint: string }[] = []): StoredConnectionOutcome {
  return { connection_id: bank.id, pages_fetched: bank.accounts.length, failures,
    windows: bank.accounts.map(a => ({ endpoint: `/accounts/${a.uid}/transactions`, date_from: new Date().toISOString().slice(0,10), resumed: false })) };
}
export function partFailure(bank: ScreenBank, index: number, kind = 'balances', code = 'network_error') {
  return { error_code: code, endpoint: `/accounts/${bank.accounts[index]!.uid}/${kind}` };
}
export async function screenRun(sql: Sql, at: string, outcomes: StoredConnectionOutcome[], status = 'completed') {
  await sql`insert into public.sync_runs (started_at, finished_at, status, connection_outcomes)
    values (${at}, ${status === 'running' ? null : new Date(Date.parse(at) + 30_000).toISOString()}, ${status}, ${sql.json(outcomes as never)})`;
  for (const o of outcomes) if ((o.windows?.length ?? 0) > 0) await sql`insert into public.connection_accesses (connection_id, accessed_at) values (${o.connection_id}, ${at})`;
}
