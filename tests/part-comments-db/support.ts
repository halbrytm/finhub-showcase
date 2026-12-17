/** CZĘŚCI verifier fixtures: invented values only; every caller rolls back all data and DDL. */
import { readFileSync } from 'node:fs';
import type { TransactionSql } from 'postgres';
import { become, becomeOwner, createUser, insertCategory, insertTransaction, provision, seedHousehold } from '../rls/support.ts';
import { legacySaveSplitAsOwner } from '../czesci-ui/split-seed.ts';

export async function mutation(tx: TransactionSql) {
  const path = process.env.FINHUB_PART_COMMENTS_MUTATION;
  if (!path) return;
  if (!path.startsWith('/tmp/finhub-part-comments-verifier/')) throw Error('mutation must be outside repository');
  await tx.unsafe(readFileSync(path, 'utf8'));
}
export async function fixture(tx: TransactionSql) {
  const h = await seedHousehold(tx);
  const b = await createUser(tx, 'invented-part-author'); await provision(tx, b);
  const part = await insertCategory(tx), next = await insertCategory(tx), last = await insertCategory(tx);
  const suffix = crypto.randomUUID();
  const names = { remainder: `Reszta ${suffix}`, part: `Łąka ${suffix}`, next: `Śliwki ${suffix}`, last: `Zebra ${suffix}` };
  for (const [id, name] of [[h.categoryId, names.remainder], [part, names.part], [next, names.next], [last, names.last]]) {
    await tx`update public.categories set name=${name!} where id=${id!}`;
  }
  const booked = await insertTransaction(tx, h.accountId, h.rawPayloadId);
  await tx`update public.transactions set amount_minor=100, category_id=${h.categoryId}, category_source='import' where id in (${h.transactionId}, ${booked})`;
  return { ...h, b, part, next, last, names, booked };
}
export type Fixture = Awaited<ReturnType<typeof fixture>>;
// CZĘŚCI 3.4 revoked `save_split` from members (migration 20261109200600; their refusal: tests/czesci-ui/revoke.test.ts).
// These tests are of the database's own rules, the legacy save's folds included (spec §6: it folds for as long as
// `save_split` can be called — now by its owner only), so the legacy save runs as its owner with the member's claims:
// the same function, `auth.uid()` the member.
export async function save(tx: TransactionSql, f: Fixture, parts = [{ categoryId: f.part, amountMinor: 40 }], remainder = f.categoryId, id = f.transactionId) {
  await become(tx, 'authenticated', f.memberId);
  await legacySaveSplitAsOwner(tx, id, remainder, parts);
  await becomeOwner(tx);
}
export interface PartComment { id: string; transaction_id: string; part: string | null; body: string; updated_by: string; updated_at: Date }
export async function add(tx: TransactionSql, f: Fixture, part: string | null, body = 'Invented note', author = f.memberId, at = '2026-01-02T00:00:00Z', id = f.transactionId) {
  const [row] = await tx<PartComment[]>`insert into public.transaction_part_comments(transaction_id,part,body,updated_by,updated_at)
    values (${id},${part},${body},${author},${at}) returning *`;
  return row!;
}
export async function whole(tx: TransactionSql, id: string) {
  return (await tx`select * from public.transaction_comments where transaction_id=${id}`)[0];
}
export async function parts(tx: TransactionSql, id: string) {
  return tx`select * from public.transaction_part_comments where transaction_id=${id} order by id`;
}
export async function setWhole(tx: TransactionSql, f: Fixture, body: string, id = f.transactionId) {
  await tx`insert into public.transaction_comments(transaction_id,body,updated_by,updated_at)
    values (${id},${body},${f.memberId},'2026-01-01T00:00:00Z')`;
}
/** PostgreSQL fires the same deferred events here as at COMMIT, without persisting fixtures. */
export async function settle(tx: TransactionSql) {
  await tx.unsafe('set constraints all immediate');
  await tx.unsafe('set constraints all deferred');
}
export async function carry(tx: TransactionSql, f: Fixture) {
  await become(tx, 'service_role', null);
  await tx`select public.pair_hold(${f.transactionId}::uuid,${f.booked}::uuid)`;
  await becomeOwner(tx);
  await settle(tx);
}
