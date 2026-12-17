// Loaded before the executable. No request can reach the bank in this test.
import { appendFileSync, readFileSync } from "node:fs";
import postgres from "postgres";

if (process.env.FINHUB_TEST_NOW) {
  const NativeDate = Date;
  const frozen = process.env.FINHUB_TEST_NOW;
  globalThis.Date = class extends NativeDate {
    constructor(...args) { super(...(args.length ? args : [frozen])); }
    static now() { return new NativeDate(frozen).getTime(); }
  };
}

const scenario = JSON.parse(readFileSync(process.env.FINHUB_TEST_SCENARIO, "utf8"));
const log = process.env.FINHUB_TEST_REQUEST_LOG;
appendFileSync(log, JSON.stringify({ kind: "loaded" }) + "\n");
const db = postgres(process.env.FINHUB_PROBE_DB_URL, { max: 1, prepare: false, idle_timeout: 1 });
const hits = new Map();
globalThis.fetch = async (input) => {
  const url = new URL(String(input));
  const account = decodeURIComponent(url.pathname.split("/")[2]);
  const count = hits.get(account) ?? 0;
  hits.set(account, count + 1);
  const [row] = await db`select count(*)::int as n from public.connection_accesses where connection_id = ${process.env.FINHUB_TEST_CONNECTION_ID}`;
  appendFileSync(log, JSON.stringify({ kind: "request", url: String(url), accessCount: row.n }) + "\n");
  const page = scenario[account]?.[count];
  if (!page) throw new Error("THROWN_BANK_SENTINEL account-uid-SENTINEL");
  if (page.throw) throw new Error("THROWN_BANK_SENTINEL account-uid-SENTINEL");
  return new Response(page.bytesBase64 ? Buffer.from(page.bytesBase64, "base64") : page.text, { status: page.status ?? 200 });
};
