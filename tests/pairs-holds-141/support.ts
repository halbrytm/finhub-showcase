/** #141 verifier: invented rows only. Rollback fixtures; optional disposable local mutation DB. */
import postgres, { type TransactionSql } from 'postgres';
import { seedHousehold, insertAccount, createUser, provision, become } from '../rls/support.ts';
export { become, becomeOwner, attempt, inRolledBackTransaction } from '../rls/support.ts';
export function connection() {
  const db = process.env.FINHUB_141_DB ?? 'postgres';
  if (!['postgres', 'pairs_141_mutation'].includes(db)) throw Error('Local verification databases only');
  return postgres(`postgresql://postgres:postgres@127.0.0.1:54322/${db}`, { max: 8, prepare: false, onnotice: () => {}, connect_timeout: 5 });
}
export async function fixture(tx: TransactionSql) {
  const h = await seedHousehold(tx);
  const b = await insertAccount(tx, h.connectionId);
  const second = await createUser(tx, 'invented-second'); await provision(tx, second);
  await tx`update public.accounts set own_number='PL11111111111111111111111111' where id=${h.accountId}`;
  await tx`update public.accounts set own_number='PL22222222222222222222222222' where id=${b}`;
  await tx`update public.pairing_settings set enabled=true, window_days=3`;
  return { ...h, b, second };
}
export type Fixture = Awaited<ReturnType<typeof fixture>>;
export async function row(tx: TransactionSql, f: Fixture, o: { account?: string; direction?: string; status?: string;
  amount?: number; currency?: string; day?: string; category?: string | null } = {}) {
  const day = o.day ?? '2026-10-15', status = o.status ?? 'BOOK';
  const [r] = await tx`insert into public.transactions(account_id,entry_reference,booking_date,transaction_date,
    transaction_date_resolved,status,amount_minor,currency,direction,raw_payload_id,category_id,category_source,counterparty_number)
    values (${o.account ?? f.accountId},${crypto.randomUUID()},${status === 'BOOK' ? day : null},${day},${day},
    ${status},${o.amount ?? 12345},${o.currency ?? 'PLN'},${o.direction ?? 'DBIT'},${f.rawPayloadId},${o.category ?? null},
    ${o.category ? 'manual' : null},${(o.account ?? f.accountId) === f.accountId ? 'PL22222222222222222222222222' : 'PL11111111111111111111111111'}) returning id`;
  return r!.id as string;
}
export async function linked(tx: TransactionSql, f: Fixture, opts: { holdDirection?: 'DBIT'|'CRDT'; partnerHold?: boolean; category?: boolean } = {}) {
  const dir = opts.holdDirection ?? 'DBIT';
  const hold = await row(tx,f,{status:'HOLD', direction:dir});
  const partner = await row(tx,f,{account:f.b,direction:dir === 'DBIT'?'CRDT':'DBIT',status:opts.partnerHold?'HOLD':'BOOK',category:opts.category?f.categoryId:null});
  await become(tx,'authenticated',f.memberId);
  const [p] = await tx`select public.link_own_transfer_pair(${hold},${partner}) as id`;
  // Formation is a prior operation in the real flow: validate its deferred INSERT now,
  // before simulating a later sync in the same rollback fixture.
  await tx`set constraints transaction_pairs_complete immediate`;
  await tx`set constraints transaction_pairs_complete deferred`;
  return { hold, partner, pair:p!.id as string };
}
export async function carry(tx: TransactionSql, h: string, b: string) {
  await become(tx,'service_role',null); await tx`select public.pair_hold(${h},${b})`;
}
export async function pairLogs(tx: TransactionSql, ids: string[]) {
  return tx`select entity_id,actor,source,old_value,new_value from public.activity_log
    where field='pair' and entity_id in ${tx(ids)} order by id`;
}
