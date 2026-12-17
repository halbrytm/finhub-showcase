/** §12 owner-run script: all keys throwaway; only loopback HTTP; committed fixtures explicitly
 * removed in finally. The switch's original state is restored. Never reads the real key dirs. */
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import { promisify } from 'node:util';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Sql } from 'postgres';
import { connect, createUser, DB_URL, provision } from '../rls/support.ts';
import { authSecret, decrypt, receiverPublic } from './decrypt.ts';
const exec = promisify(execFile);
let sql: Sql;
let directory: string;
let originalSwitch: { singleton: boolean; enabled: boolean }[];
const envFor = (dir: string): NodeJS.ProcessEnv => ({ NODE_ENV: 'test' as const, PATH: process.env.PATH, HOME: dir, FINHUB_VAPID_DIR: dir, FINHUB_NOTIFY_DB_URL: DB_URL, FINHUB_VAPID_SUBJECT: 'mailto:push-test@example.invalid' });
async function run(script: string, args: string[] = [], env = envFor(directory)) {
  try {
    const result = await exec(process.execPath, [script, ...args], { env, timeout: 30000 });
    return { code: 0, ...result };
  } catch (error) {
    const e = error as { code: number; stdout: string; stderr: string };
    return { code: e.code, stdout: e.stdout, stderr: e.stderr };
  }
}
beforeAll(async () => {
  sql = await connect();
  originalSwitch = await sql`select singleton,enabled from private.notify_settings`;
  directory = mkdtempSync(join(tmpdir(), 'finhub-push-p1-'));
  const generated = await run('scripts/vapid-keys/index.ts');
  expect(generated.code).toBe(0);
});
afterAll(async () => {
  if (sql) {
    await sql`delete from private.notify_settings`;
    for (const row of originalSwitch ?? []) await sql`insert into private.notify_settings (singleton,enabled) values (${row.singleton},${row.enabled})`;
    await sql.end({ timeout: 5 });
  }
  if (directory) rmSync(directory, { recursive: true, force: true });
});

it('key generation writes valid P-256 JWK 0600, prints public only, refuses overwrite', async () => {
  const dir = mkdtempSync(join(tmpdir(), "finhub-push-key-'quoted-"));
  try {
    const first = await run('scripts/vapid-keys/index.ts', [], envFor(dir));
    expect(first.code).toBe(0);
    const path = join(dir,'vapid.json');
    const stored = readFileSync(path, 'utf8');
    const jwk = JSON.parse(stored);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(jwk.kty).toBe('EC'); expect(jwk.crv).toBe('P-256');
    const publicKey = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x,'base64url'), Buffer.from(jwk.y,'base64url')]).toString('base64url');
    const combined = first.stdout + first.stderr;
    // Boolean assertions intentionally prevent a failing test from printing secret material.
    expect(combined.includes(jwk.d), 'private scalar leaked').toBe(false);
    expect(combined.includes(stored.trim()), 'private JWK leaked').toBe(false);
    expect(combined.includes(publicKey)).toBe(true);
    expect(combined).toContain('NEXT_PUBLIC_VAPID_PUBLIC_KEY');
    expect(combined).toContain('VAPID_PRIVATE_JWK=');
    const second = await run('scripts/vapid-keys/index.ts', [], envFor(dir));
    expect(second.code).toBe(1);
    expect(readFileSync(path,'utf8') === stored, 'existing key overwritten').toBe(true);
    expect((second.stdout + second.stderr).includes(jwk.d), 'refusal leaked scalar').toBe(false);
  } finally { rmSync(dir, { recursive:true, force:true }); }
});
it('blank key override refuses rather than falling back to real home', async () => {
  const result = await run('scripts/vapid-keys/index.ts', [], { ...envFor(directory), FINHUB_VAPID_DIR: '' });
  expect(result.code).toBe(1);
});

type Seen = { path: string; headers: IncomingHttpHeaders; body: Buffer };
async function withListener(body: (ctx: { user: string; other: string; base: string; seen: Seen[] }) => Promise<void>, hook?: (path: string, user: string) => Promise<void>) {
  const users: string[] = [];
  let owner = '';
  const seen: Seen[] = [];
  const server = createServer(async (req,res) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const path = req.url!;
      seen.push({ path, headers: req.headers, body: Buffer.concat(chunks) });
      await hook?.(path, owner);
      const status = Number(path.split('/')[1]);
      if (status === 302) res.setHeader('Location', '/201/redirect-target');
      res.writeHead(status).end('untrusted push response: SECRET-CANARY');
    } catch { res.writeHead(500).end(); }
  });
  await new Promise<void>(resolve => server.listen(0,'127.0.0.1',resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('listener missing address');
  const base = `http://127.0.0.1:${address.port}`;
  try {
    await sql.begin(async tx => {
      owner = await createUser(tx,'push-script-owner'); users.push(owner);
      const other = await createUser(tx,'push-script-other'); users.push(other);
      await provision(tx,owner); await provision(tx,other);
    });
    await body({ user:owner, other:users[1]!, base, seen });
  } finally {
    // auth.users CASCADE removes all personal push fixtures, regardless of test success.
    for (const user of users) await sql`delete from auth.users where id=${user}`;
    await new Promise<void>((resolve,reject) => server.close(error => error ? reject(error) : resolve()));
  }
}
async function subscribe(user: string, endpoint: string) {
  await sql`insert into public.push_subscriptions (user_id,endpoint,p256dh,auth) values (${user},${endpoint},${receiverPublic},${authSecret})`;
}
function countsOnly(output: string) {
  const lines = output.trim().split('\n');
  expect(lines).toHaveLength(8);
  for (const line of lines) expect(line).toMatch(/^[^:\n]+: \d+$/u);
  expect(output.includes(receiverPublic)).toBe(false);
  expect(output.includes(authSecret)).toBe(false);
  expect(output.includes('SECRET-CANARY')).toBe(false);
  expect(output.includes('127.0.0.1')).toBe(false);
}
it('AC6 / AC5a: 404/410 delete once; 201/202 stamp success; 5xx/429/413 kept; other member and pre-deleted endpoint never sent', async () => withListener(async ({ user,other,base,seen }) => {
  await sql`update private.notify_settings set enabled=true`;
  for (const status of [201,202,404,410,500,429,413,302]) await subscribe(user, `${base}/${status}/owner`);
  await subscribe(other,`${base}/201/other-member`);
  await subscribe(user,`${base}/201/pre-deleted`);
  await sql`delete from public.push_subscriptions where endpoint=${`${base}/201/pre-deleted`}`;
  const result = await run('scripts/notify-test/index.ts',['--user',user],{ ...envFor(directory), FINHUB_NOTIFY_EXTRA_HOSTS: base });
  expect(result.code).toBe(0); expect(result.stderr).toBe(''); countsOnly(result.stdout);
  for (const status of [201,202,500,429,413,302]) expect(seen.filter(r => r.path === `/${status}/owner`)).toHaveLength(5);
  for (const status of [404,410]) expect(seen.filter(r => r.path === `/${status}/owner`)).toHaveLength(1);
  expect(seen.some(r => /other-member|pre-deleted|redirect-target/.test(r.path))).toBe(false);
  const survivors = await sql`select endpoint,last_success_at from public.push_subscriptions where user_id=${user}`;
  expect(survivors).toHaveLength(6);
  for (const row of survivors) expect(row.last_success_at !== null).toBe(/\/20[12]\//.test(row.endpoint));
  expect((await sql`select * from public.notification_sent where user_id=${user}`).length).toBe(0);
  const examples = seen.filter(r => r.path === '/201/owner').map(r => JSON.parse(decrypt(r.body).toString()));
  expect(new Set(examples.map(p => p.body)).size).toBe(5);
  for (const payload of examples) {
    expect(payload.title).toBe('FinHub'); expect(payload.body).toContain('TEST'); expect(payload.path).toMatch(/^\/(?!\/)/);
  }
  for (const request of seen) {
    expect(request.headers['content-encoding']).toBe('aes128gcm'); expect(request.headers.authorization).toMatch(/^vapid t=/);
  }
  const again = await run('scripts/notify-test/index.ts',['--user',user],{ ...envFor(directory), FINHUB_NOTIFY_EXTRA_HOSTS: base });
  expect(again.code).toBe(0);
  for (const status of [404,410]) expect(seen.filter(r => r.path === `/${status}/owner`)).toHaveLength(1);
}), 30000);

it('AC21 switch off refuses with zero sends; --force-test explicitly overrides it', async () => withListener(async ({ user,base,seen }) => {
  await subscribe(user,`${base}/201/owner`);
  await sql`update private.notify_settings set enabled=false`;
  const refused = await run('scripts/notify-test/index.ts',['--user',user],{ ...envFor(directory), FINHUB_NOTIFY_EXTRA_HOSTS: base });
  expect(refused.code).toBe(1); expect(refused.stderr).toContain('--force-test'); expect(seen).toHaveLength(0);
  const forced = await run('scripts/notify-test/index.ts',['--user',user,'--force-test'],{ ...envFor(directory), FINHUB_NOTIFY_EXTRA_HOSTS: base });
  expect(forced.code).toBe(0); countsOnly(forced.stdout); expect(seen).toHaveLength(5);
}), 30000);

it('refuses a non-member and requires explicit DB URL and --user before any send', async () => withListener(async ({ user,base,seen }) => {
  await subscribe(user,`${base}/201/owner`);
  await sql`update private.notify_settings set enabled=true`;
  await sql`delete from public.household_members where user_id=${user}`;
  expect((await run('scripts/notify-test/index.ts',['--user',user])).code).toBe(1);
  expect((await run('scripts/notify-test/index.ts',[])).code).toBe(1);
  expect((await run('scripts/notify-test/index.ts',['--user',user],{ ...envFor(directory), FINHUB_NOTIFY_DB_URL:'' })).code).toBe(1);
  expect(seen).toHaveLength(0);
}), 30000);

it('AC5a: deletion confirmed between test examples prevents later sends to that device', async () => withListener(async ({ user,base,seen }) => {
  await sql`update private.notify_settings set enabled=true`;
  await subscribe(user,`${base}/201/delete-between`);
  const result = await run('scripts/notify-test/index.ts',['--user',user],{ ...envFor(directory), FINHUB_NOTIFY_EXTRA_HOSTS: base });
  expect(result.code).toBe(0);
  expect((await sql`select * from public.push_subscriptions where user_id=${user}`).length).toBe(0);
  expect(seen, 'only the first request precedes the confirmed deletion').toHaveLength(1);
}, async (path,user) => {
  if (path === '/201/delete-between') await sql`delete from public.push_subscriptions where user_id=${user}`;
}), 30000);

it('AC21: switching off between test examples prevents later unforced sends', async () => withListener(async ({ user,base,seen }) => {
  await sql`update private.notify_settings set enabled=true`;
  await subscribe(user,`${base}/201/off-between`);
  await run('scripts/notify-test/index.ts',['--user',user],{ ...envFor(directory), FINHUB_NOTIFY_EXTRA_HOSTS: base });
  expect(seen, 'only the first request precedes the confirmed global switch-off').toHaveLength(1);
}, async path => {
  if (path === '/201/off-between') await sql`update private.notify_settings set enabled=false`;
}), 30000);


it('allowlist: unlisted loopback is not contacted, mutated, or echoed even with --force-test', async () => withListener(async ({ user,base,seen }) => {
  const endpoint = `${base}/201/ENDPOINT-CANARY?token=TOKEN-CANARY`;
  await subscribe(user,endpoint);
  const result = await run('scripts/notify-test/index.ts',['--user',user,'--force-test']);
  expect(result.code).toBe(0); expect(result.stderr).toBe(''); countsOnly(result.stdout);
  expect(result.stdout).toContain('Nieprawidłowe lub niedozwolone subskrypcje: 1');
  expect(seen).toHaveLength(0);
  expect(/ENDPOINT-CANARY|TOKEN-CANARY/.test(result.stdout + result.stderr)).toBe(false);
  const rows = await sql`select last_success_at from public.push_subscriptions where user_id=${user}`;
  expect(rows).toHaveLength(1); expect(rows[0]!.last_success_at).toBeNull();
}), 30000);

it('AC5a: deletion with --force-test still prevents later sends', async () => withListener(async ({ user,base,seen }) => {
  await subscribe(user,`${base}/201/force-delete`);
  const result = await run('scripts/notify-test/index.ts',['--user',user,'--force-test'],{ ...envFor(directory), FINHUB_NOTIFY_EXTRA_HOSTS: base });
  expect(result.code).toBe(0); countsOnly(result.stdout);
  expect(seen).toHaveLength(1);
  expect((await sql`select id from public.push_subscriptions where user_id=${user}`).length).toBe(0);
}, async (path,user) => {
  if (path === '/201/force-delete') await sql`delete from public.push_subscriptions where user_id=${user}`;
}), 30000);

it('AC21: mid-run switch-off stops all devices and reports partial counts without data', async () => withListener(async ({ user,base,seen }) => {
  await sql`update private.notify_settings set enabled=true`;
  await subscribe(user,`${base}/201/first-device`);
  await subscribe(user,`${base}/201/second-device`);
  const result = await run('scripts/notify-test/index.ts',['--user',user],{ ...envFor(directory), FINHUB_NOTIFY_EXTRA_HOSTS: base });
  expect(result.code).toBe(1); countsOnly(result.stdout);
  expect(result.stdout).toContain('Wysłane: 1');
  expect(result.stderr).toContain('wyłączono w trakcie');
  expect(/first-device|second-device|127\.0\.0\.1|SECRET-CANARY/.test(result.stderr)).toBe(false);
  expect(seen).toHaveLength(1);
}, async () => { await sql`update private.notify_settings set enabled=false`; }), 30000);

it('AC21: switch row disappearing mid-run fails closed', async () => withListener(async ({ user,base,seen }) => {
  await sql`insert into private.notify_settings (singleton,enabled) values (true,true) on conflict (singleton) do update set enabled=true`;
  await subscribe(user,`${base}/201/switch-missing`);
  const result = await run('scripts/notify-test/index.ts',['--user',user],{ ...envFor(directory), FINHUB_NOTIFY_EXTRA_HOSTS: base });
  expect(result.code).toBe(1); countsOnly(result.stdout); expect(seen).toHaveLength(1);
}, async () => { await sql`delete from private.notify_settings`; }), 30000);
