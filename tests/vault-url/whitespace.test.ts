/**
 * Handoff item from #269 round 1 (20261211150000_vault_url_whitespace.sql): the sync and
 * notify-checks senders refuse a Vault URL holding whitespace or a control character, naming only
 * the secret, never its value, and queue nothing; a clean URL is still queued unchanged. Every test
 * runs in a rolled-back transaction, so the invented values and queued requests are never committed
 * and nothing is sent. Vault is empty before and after.
 */
import type { Sql, TransactionSql } from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { attempt, connect, inRolledBackTransaction } from "../rls/support.ts";

const KEY = "sb_publishable_INVENTED_KEY_VALUE_789";
const TRIGGER = "INVENTED-TRIGGER-SECRET-VALUE-789";
const BASE = "http://vault-url.example.invalid/functions/v1";

let sql: Sql;
beforeAll(async () => {
  sql = await connect();
  expect(await sql`select name from vault.secrets`).toHaveLength(0);
});
afterAll(async () => {
  if (!sql) return;
  try { expect(await sql`select name from vault.secrets`).toHaveLength(0); }
  finally { await sql.end({ timeout: 5 }); }
});

const senders = [
  { name: "trigger_scheduled_sync", secret: "finhub_sync_url", path: "sync", call: (tx: TransactionSql) => tx`select private.trigger_scheduled_sync()` },
  { name: "trigger_notify_checks", secret: "finhub_notify_checks_url", path: "notify-checks", call: (tx: TransactionSql) => tx`select private.trigger_notify_checks(false)` },
] as const;

async function fill(tx: TransactionSql, secret: string, url: string): Promise<void> {
  await tx`select vault.create_secret(${url}, ${secret})`;
  await tx`select vault.create_secret(${KEY}, 'finhub_publishable_key')`;
  await tx`select vault.create_secret(${TRIGGER}, 'finhub_sync_trigger_secret')`;
}
async function queuedUrls(tx: TransactionSql): Promise<string[]> {
  return (await tx<{ url: string }[]>`select url from net.http_request_queue order by id`).map((r) => r.url);
}

describe.each(senders)("private.$name", ({ name, secret, path, call }) => {
  it("queues a clean URL exactly as stored", async () => inRolledBackTransaction(sql, async (tx) => {
    const url = `${BASE}/${path}`;
    await fill(tx, secret, url);
    const before = await queuedUrls(tx);
    await call(tx);
    expect(await queuedUrls(tx)).toEqual([...before, url]);
  }));

  it.each(["\n", "\r\n", " ", "\t", "\u0007", " trailing-space ", "/a b"])(
    "refuses a URL containing %j, naming the secret and not the value, queuing nothing", async (bad) =>
      inRolledBackTransaction(sql, async (tx) => {
        const value = `${BASE}/${path}-PRIVATE-VALUE${bad}`;
        await fill(tx, secret, value);
        const before = await queuedUrls(tx);
        const out = await attempt(tx, (sp) => call(sp));
        expect(out.code).toBe("P0001");
        expect(out.message).toBe(`private.${name}: Vault secret "${secret}" must not contain whitespace or control characters`);
        expect(out.message).not.toContain("PRIVATE-VALUE");
        expect(await queuedUrls(tx)).toEqual(before);
      }));

  it("still reports a missing URL before anything else", async () => inRolledBackTransaction(sql, async (tx) => {
    const out = await attempt(tx, (sp) => call(sp));
    expect(out.code).toBe("P0001");
    expect(out.message).toContain(`missing Vault secret "${secret}"`);
  }));
});
