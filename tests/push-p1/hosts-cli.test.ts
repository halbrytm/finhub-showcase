/** Malformed extra origins must be refused before database work. A throwaway PostgreSQL-wire
 * rejection listener counts connection attempts; a valid-config positive control reaches it.
 * No database, bank, real key directory or push service is used. */
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, expect, it } from 'vitest';
const exec = promisify(execFile);
let directory: string;
let server: Server;
let attempts = 0;
let dbUrl: string;
async function invoke(extra?: string) {
  const env = {
    NODE_ENV: 'test' as const, PATH: process.env.PATH, HOME: directory, FINHUB_VAPID_DIR: directory,
    FINHUB_NOTIFY_DB_URL: dbUrl, FINHUB_VAPID_SUBJECT: 'mailto:test@example.invalid',
    ...(extra === undefined ? {} : { FINHUB_NOTIFY_EXTRA_HOSTS: extra }),
  };
  try {
    return { code: 0, ...await exec(process.execPath, ['scripts/notify-test/index.ts', '--user', '00000000-0000-0000-0000-000000000147', '--force-test'], { env, timeout: 10000 }) };
  } catch (error) {
    const e = error as { code: number; stdout: string; stderr: string };
    return { code: e.code, stdout: e.stdout, stderr: e.stderr };
  }
}
beforeAll(async () => {
  directory = mkdtempSync(join(tmpdir(), 'finhub-hosts-cli-'));
  await exec(process.execPath, ['scripts/vapid-keys/index.ts'], { env: { NODE_ENV: 'test' as const, PATH: process.env.PATH, HOME: directory, FINHUB_VAPID_DIR: directory } });
  server = createServer(socket => {
    attempts++;
    socket.on('error', () => {});
    socket.once('data', () => {
      const body = Buffer.from('SFATAL\0C28000\0MDATABASE-CANARY\0\0');
      const length = Buffer.alloc(4); length.writeUInt32BE(body.length + 4);
      socket.end(Buffer.concat([Buffer.from('E'), length, body]));
    });
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('missing fake DB port');
  dbUrl = `postgres://invented:invented@127.0.0.1:${address.port}/invented`;
});
afterAll(async () => {
  if (server?.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  if (directory) rmSync(directory, { recursive: true, force: true });
});

it.each([undefined, 'http://127.0.0.1:54999', 'https://example.invalid,http://127.0.0.1:54999'])('positive control: valid/unset extras reach fake database: %s', async extra => {
  const before = attempts;
  const result = await invoke(extra);
  expect(result.code).toBe(1);
  expect(attempts).toBeGreaterThan(before);
  expect(result.stderr).not.toContain('FINHUB_NOTIFY_EXTRA_HOSTS:');
  expect(/DATABASE-CANARY|invented|127\.0\.0\.1/.test(result.stdout + result.stderr)).toBe(false);
});

it.each([
  '', ' ', '*', '*.push.apple.com', 'ENV-CANARY.invalid', '//ENV-CANARY.invalid',
  'ftp://ENV-CANARY.invalid', 'https://ENV-CANARY.invalid/path',
  'https://ENV-CANARY.invalid/', 'https://ENV-CANARY.invalid?token=TOKEN-CANARY',
  'https://ENV-CANARY.invalid#TOKEN-CANARY', 'https://USER-CANARY:PASS-CANARY@example.invalid',
  'https://example.invalid,', ',https://example.invalid',
  'http://127.0.0.1:54999,https://ENV-CANARY.invalid/path',
])('malformed extras refused before any DB connection, without echo: %j', async extra => {
  const before = attempts;
  const result = await invoke(extra);
  expect(result.code).toBe(1);
  expect(result.stderr).toContain('FINHUB_NOTIFY_EXTRA_HOSTS:');
  expect(result.stdout).toBe('');
  expect(attempts).toBe(before);
  expect(/ENV-CANARY|TOKEN-CANARY|USER-CANARY|PASS-CANARY|DATABASE-CANARY/.test(result.stdout + result.stderr)).toBe(false);
});
