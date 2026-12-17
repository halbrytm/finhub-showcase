/** AC7, AC8 defaults, AC21 and §6 once: invented fixtures, every test rolls back. */
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Sql, TransactionSql } from 'postgres';
import { attempt, become, becomeOwner, connect, createUser, inRolledBackTransaction, provision } from '../rls/support.ts';
import { authSecret, receiverPublic } from './decrypt.ts';
let sql: Sql;
beforeAll(async () => { sql = await connect(); });
afterAll(async () => { await sql?.end({ timeout: 5 }); });
const tables = ['push_subscriptions', 'notification_settings', 'notification_sent', 'private.notify_settings'] as const;
const roles = ['memberA', 'memberB', 'aal1', 'outsider', 'anon', 'service_role'] as const;
const ops = ['select', 'insert', 'update', 'delete'] as const;
async function settings(tx: TransactionSql, user: string) {
  return tx`insert into public.notification_settings (user_id,new_rows,broken,deadline,large_spend,month_ready,new_rows_mode,large_spend_threshold_minor) values (${user},false,false,false,false,false,'daily',12345)`;
}
async function fixture(tx: TransactionSql) {
  const a = await createUser(tx, 'push-a'), b = await createUser(tx, 'push-b'), outsider = await createUser(tx, 'push-outsider');
  await provision(tx, a); await provision(tx, b);
  for (const user of [a, b]) {
    await tx`insert into public.push_subscriptions (user_id,endpoint,p256dh,auth) values (${user},${`http://127.0.0.1/device/${user}`},${receiverPublic},${authSecret})`;
    await settings(tx, user);
    await tx`insert into public.notification_sent (user_id,kind,occurrence_key) values (${user},'new_rows','run-invented')`;
  }
  return { a, b, outsider };
}
for (const table of tables) for (const role of roles) for (const op of ops) {
  it(`AC7 ${table} × ${role} × ${op}`, async () => inRolledBackTransaction(sql, async tx => {
    const { a, b, outsider } = await fixture(tx);
    const member = role === 'memberA' || role === 'memberB';
    const service = role === 'service_role';
    const uid = role === 'memberB' ? b : role === 'outsider' ? outsider : a;
    if (op === 'insert' && table === 'notification_settings') await tx`delete from public.notification_settings where user_id=${uid}`;
    await become(tx, service ? 'service_role' : role === 'anon' ? 'anon' : 'authenticated', role === 'anon' || service ? null : uid, role === 'aal1' ? 'aal1' : 'aal2');
    const result = await attempt(tx, async sp => {
      const ident = table === 'private.notify_settings' ? sp('private.notify_settings') : sp(`public.${table}`);
      if (op === 'select') return sp`select * from ${ident}`;
      if (op === 'delete') return sp`delete from ${ident}`;
      if (op === 'update') {
        if (table === 'push_subscriptions') return sp`update ${ident} set last_success_at=now()`;
        if (table === 'notification_settings') return sp`update ${ident} set new_rows=true`;
        if (table === 'notification_sent') return sp`update ${ident} set sent_at=now()`;
        return sp`update ${ident} set enabled=true`;
      }
      if (table === 'push_subscriptions') return sp`insert into ${ident} (user_id,endpoint,p256dh,auth) values (${uid},${`http://127.0.0.1/new/${crypto.randomUUID()}`},${receiverPublic},${authSecret})`;
      if (table === 'notification_settings') return settings(sp, uid);
      if (table === 'notification_sent') return sp`insert into ${ident} (user_id,kind,occurrence_key) values (${uid},'new_rows','second-run')`;
      return sp`insert into ${ident} values (true,true)`;
    });
    let expected: number | 'denied' = 'denied';
    if (table === 'push_subscriptions') {
      if (op === 'select' || op === 'delete') expected = service ? 2 : member ? 1 : role === 'anon' ? 'denied' : 0;
      if (op === 'insert' && member) expected = 1;
      if (op === 'update' && service) expected = 2;
    }
    if (table === 'notification_settings') {
      if (op === 'select' || op === 'update') expected = member ? 1 : role === 'anon' || service ? 'denied' : 0;
      if (op === 'insert' && member) expected = 1;
    }
    if (table === 'notification_sent') {
      if (op === 'select') expected = service ? 2 : member ? 1 : role === 'anon' ? 'denied' : 0;
      if (op === 'insert' && service) expected = 1;
    }
    if (expected === 'denied') expect(result.code).toBe('42501');
    else {
      expect(result.refused).toBe(false);
      expect(result.rowCount).toBe(expected);
      if (op === 'select' && member) expect(result.rows[0]?.user_id).toBe(uid);
    }
  }));
}

it('AC7 cross-member insert, reassignment, update and delete cannot reach the other member', async () => inRolledBackTransaction(sql, async tx => {
  const { a, b, outsider } = await fixture(tx);
  for (const [caller, other] of [[a,b],[b,a]]) {
    await become(tx, 'authenticated', caller!);
    expect((await attempt(tx, sp => sp`insert into public.push_subscriptions (user_id,endpoint,p256dh,auth) values (${other!},${`http://127.0.0.1/other/${crypto.randomUUID()}`},${receiverPublic},${authSecret})`)).code).toBe('42501');
    expect((await tx`update public.notification_settings set new_rows=true where user_id=${other!}`).count).toBe(0);
    expect((await tx`delete from public.push_subscriptions where user_id=${other!}`).count).toBe(0);
    expect((await attempt(tx, sp => sp`update public.notification_settings set user_id=${outsider} where user_id=${caller!}`)).code).toBe('42501');
    await becomeOwner(tx);
    // Avoid a duplicate-PK error masking RLS's refusal of the cross-member insert.
    await tx`delete from public.notification_settings where user_id=${other!}`;
    await become(tx, 'authenticated', caller!);
    expect((await attempt(tx, sp => settings(sp, other!))).code).toBe('42501');
    await becomeOwner(tx);
    await settings(tx, other!);
  }
}));

it('column grants match the sender/member contract, with no public/anon privileges', async () => inRolledBackTransaction(sql, async tx => {
  for (const table of tables) {
    const schema = table.startsWith('private.') ? 'private' : 'public';
    const name = table.replace('private.', '');
    const cols = await tx`select column_name from information_schema.columns where table_schema=${schema} and table_name=${name}`;
    expect(cols.length).toBeGreaterThan(0);
    for (const role of ['anon', 'authenticated', 'service_role']) for (const col of cols) for (const op of ['INSERT','UPDATE']) {
      const grants = await tx`select has_column_privilege(${role}, ${`${schema}.${name}`}, ${col.column_name}, ${op}) as allowed`;
      const expected = role === 'authenticated' ? table === 'notification_settings' || (table === 'push_subscriptions' && op === 'INSERT' && ['user_id','endpoint','p256dh','auth'].includes(col.column_name))
        : role === 'service_role' ? (table === 'notification_sent' && op === 'INSERT') || (table === 'push_subscriptions' && op === 'UPDATE' && col.column_name === 'last_success_at') : false;
      expect(grants[0]!.allowed, `${role} ${table}.${col.column_name} ${op}`).toBe(expected);
    }
    const policies = await tx`select qual,with_check from pg_policies where schemaname=${schema} and tablename=${name}`;
    expect(policies.length).toBe(table === 'private.notify_settings' ? 0 : table === 'notification_sent' ? 1 : 3);
    for (const policy of policies) for (const predicate of [policy.qual, policy.with_check].filter(Boolean)) {
      expect(predicate).toContain('is_household_member()'); expect(predicate).toContain('user_id = auth.uid()');
    }
    const grantsPublic = await tx`select count(*)::int as public_grants from information_schema.table_privileges where table_schema=${schema} and table_name=${name} and grantee='PUBLIC'`;
    expect(grantsPublic[0]!.public_grants).toBe(0);
  }
}));

it('effective settings: members only, defaults for absent row, stored false/mode/threshold preserved', async () => inRolledBackTransaction(sql, async tx => {
  const { a,b,outsider } = await fixture(tx);
  await tx`delete from public.notification_settings where user_id=${b}`;
  await settings(tx, outsider);
  await become(tx, 'service_role', null);
  const rows = await tx`select * from public.notification_settings_effective()`;
  expect(rows).toHaveLength(2);
  expect(rows.find(r => r.user_id === b)).toMatchObject({ new_rows:true, broken:true, deadline:true, large_spend:true, month_ready:true, new_rows_mode:'per_sync', large_spend_threshold_minor:'100000', currency:'PLN' });
  expect(rows.find(r => r.user_id === a)).toMatchObject({ new_rows:false, broken:false, deadline:false, large_spend:false, month_ready:false, new_rows_mode:'daily', large_spend_threshold_minor:'12345' });
  await becomeOwner(tx);
  await tx`delete from public.household_members where user_id=${a}`;
  await become(tx, 'service_role', null);
  expect((await tx`select user_id from public.notification_settings_effective()`).map(r => r.user_id)).toEqual([b]);
}));

it('both definer functions refused to members/anon; service reads switch on, off and missing fail-closed', async () => inRolledBackTransaction(sql, async tx => {
  const { a } = await fixture(tx);
  for (const role of ['authenticated','anon'] as const) {
    await become(tx, role, role === 'anon' ? null : a);
    expect((await attempt(tx, sp => sp`select public.notification_settings_effective()`)).code).toBe('42501');
    expect((await attempt(tx, sp => sp`select public.notifications_enabled()`)).code).toBe('42501');
    await becomeOwner(tx);
  }
  for (const enabled of [true,false]) {
    await tx`update private.notify_settings set enabled=${enabled}`;
    await become(tx, 'service_role', null);
    expect((await tx`select public.notifications_enabled() as enabled`)[0]!.enabled).toBe(enabled);
    await becomeOwner(tx);
  }
  await tx`delete from private.notify_settings`;
  await become(tx, 'service_role', null);
  expect((await tx`select public.notifications_enabled() as enabled`)[0]!.enabled).toBe(false);
}));

it('§6 once guard: duplicate triple rejected, distinct user/kind/key allowed; blanks/unknown kinds refused', async () => inRolledBackTransaction(sql, async tx => {
  const { a,b } = await fixture(tx);
  await become(tx, 'service_role', null);
  const insert = (user: string, kind: string, key: string) => attempt(tx, sp => sp`insert into public.notification_sent (user_id,kind,occurrence_key) values (${user},${kind},${key})`);
  expect((await insert(a,'new_rows','run-invented')).code).toBe('23505');
  for (const [user,kind,key] of [[b,'large_spend','run-invented'],[a,'broken','run-invented'],[a,'new_rows','run-other']]) expect((await insert(user!,kind!,key!)).refused).toBe(false);
  for (const key of ['', ' ', '\n\t\r']) expect((await insert(a,'new_rows',key)).code).toBe('23514');
  expect((await insert(a,'invented_kind','key')).code).toBe('23514');
  const conflict = await tx`insert into public.notification_sent (user_id,kind,occurrence_key) values (${a},'new_rows','run-invented') on conflict do nothing`;
  expect(conflict.count).toBe(0);
}));
