import { spawn } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const entry = join(root, "scripts/iskra-probe/index.ts");
const preload = join(root, "tests/iskra-probe/fake-fetch.mjs");
const appId = "invented-app-private-canary";
const sessionId = "invented_session_private_canary";
const uid = "invented-account-private-canary";
const iban = "PL00112233445566778899001122";
const continuation = "invented-continuation-private-canary";
const redirect = "https://example.invalid/callback";
const fullArgs = ["--redirect-url", redirect, "--valid-days", "1"];
let temp: string;
let config: string;
let pem: string;
let sequence = 0;

type Reply = { path: string; base64: string; status?: number; throw?: string; bodyError?: string };
type Request = { path: string; query: string; method: string; authorization: string; body?: Record<string, unknown> };
function response(path: string, body: unknown, status = 200): Reply {
  return { path, status, base64: Buffer.from(JSON.stringify(body)).toString("base64") };
}
const catalogue = (maximum = 86400) => response("/aspsps", { aspsps: [{ name: "Iskra Invented Bank",
  maximum_consent_validity: maximum, psu_types: ["personal"], auth_methods: ["redirect"] }] });
function happyResponses(): Reply[] {
  return [catalogue(), response("/auth", { url: "https://example.invalid/authorize" }),
    response("/sessions", { session_id: sessionId, accounts: [{ uid, iban, name: "Zofia Fikcyjna", currency: "PLN", cash_account_type: "CACC" }] }),
    response(`/sessions/${sessionId}`, { status: "AUTHORIZED", access: { valid_until: "2031-02-17T00:00:00Z" } }),
    response(`/accounts/${uid}/details`, { iban, name: "Zofia Fikcyjna", cash_account_type: "CACC", currency: "PLN" }),
    response(`/accounts/${uid}/balances`, { balances: [{ balance_type: "ITAV", balance_amount: { amount: "76543.21", currency: "PLN" } }] }),
    response(`/accounts/${uid}/transactions`, { transactions: [{ booking_date: "2031-02-17", credit_debit_indicator: "DBIT",
      status: "BOOK", creditor_account: { iban }, remittance_information: ["Invented private purchase canary"] }], continuation_key: continuation }),
    response(`/accounts/${uid}/transactions`, { transactions: [{ value_date: "2031-02-18", credit_debit_indicator: "CRDT", status: "HOLD" }] }),
  ];
}

beforeAll(() => {
  temp = mkdtempSync(join(tmpdir(), "finhub-iskra-verifier-"));
  pem = generateKeyPairSync("rsa", { modulusLength: 2048,
    privateKeyEncoding: { format: "pem", type: "pkcs8" },
    publicKeyEncoding: { format: "pem", type: "spki" } }).privateKey;
  const key = join(temp, "fake-key.pem");
  writeFileSync(key, pem, { mode: 0o600 });
  config = join(temp, "fake.env");
  writeFileSync(config, `EB_APP_ID=${appId}\nEB_KEY_PATH=${key}\n`, { mode: 0o600 });
});
afterAll(() => { if (temp) rmSync(temp, { recursive: true, force: true }); });

async function run(args: string[], replies: Reply[] = [], options: { config?: string; output?: string; bankError?: string; errorDescription?: string } = {}) {
  const work = join(temp, String(++sequence));
  mkdirSync(work);
  const scenario = join(work, "scenario.json");
  const trace = join(work, "trace.jsonl");
  const output = options.output ?? join(work, "raw");
  writeFileSync(scenario, JSON.stringify({ responses: replies }));
  writeFileSync(trace, "", { mode: 0o600 });
  const child = spawn(process.execPath, ["--import", preload, entry, ...args], {
    cwd: root,
    // No inherited EB credentials, HOME or NODE_OPTIONS. Default paths also
    // resolve to this throwaway HOME, never the owner's directories.
    env: { NODE_ENV: "test", PATH: process.env.PATH, HOME: work, FINHUB_EB_ENV: options.config ?? config,
      FINHUB_ING_PROBE_DIR: output, ISKRA_TEST_SCENARIO: scenario, ISKRA_TEST_TRACE: trace },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  let replied = false;
  child.stdout.on("data", (chunk) => {
    stdout += String(chunk);
    if (!replied && stdout.includes("wklej tutaj pełny adres przekierowania:")) {
      replied = true;
      const requests = readRequests(trace);
      const state = requests.find((r) => r.path === "/auth")?.body?.state;
      const query = options.bankError ? `error=${encodeURIComponent(options.bankError)}&error_description=${encodeURIComponent(options.errorDescription ?? "")}` : `code=invented-code&state=${state}`;
      child.stdin.end(`${redirect}?${query}\n`);
    }
  });
  child.stderr.on("data", (chunk) => { stderr += String(chunk); });
  const code = await new Promise<number | null>((resolveCode, reject) => {
    const timeout = setTimeout(() => { child.kill("SIGKILL"); reject(new Error("Fake probe exceeded 10s")); }, 10000);
    child.on("error", (error) => { clearTimeout(timeout); reject(error); });
    child.on("close", (exitCode) => { clearTimeout(timeout); resolveCode(exitCode); });
  });
  return { code, stdout, stderr, text: stdout + stderr, requests: readRequests(trace), output };
}
function readRequests(path: string): Request[] {
  return readFileSync(path, "utf8").split("\n").filter(Boolean).map((s) => JSON.parse(s) as Request);
}
function runDir(output: string): string { return join(output, readdirSync(output)[0]!); }
function expectNoSecrets(text: string, requests: Request[]) {
  for (const secret of [appId, sessionId, uid, iban, continuation, pem.trim(), ...requests.map((r) => r.authorization.replace(/^Bearer /, ""))])
    expect(text).not.toContain(secret);
  expect(text).not.toContain("BEGIN PRIVATE KEY");
  expect(text).not.toMatch(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/);
}

describe("Iskra probe pre-network refusals", () => {
  it("--help succeeds without config or network", async () => {
    const result = await run(["--help"], [], { config: join(temp, "missing") });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Użycie:");
    expect(result.requests).toHaveLength(0);
  });
  it("missing FINHUB_EB_ENV refuses without network", async () => {
    const result = await run(["--list-only"], [], { config: join(temp, "missing") });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("Brak pliku konfiguracyjnego");
    expect(result.requests).toHaveLength(0);
  });
  it.each([
    ["missing valid-days", ["--redirect-url", redirect]],
    ["missing valid-days value", ["--redirect-url", redirect, "--valid-days"]],
    ["zero valid-days", ["--redirect-url", redirect, "--valid-days", "0"]],
    ["over CLI limit", ["--redirect-url", redirect, "--valid-days", "10000"]],
    ["negative valid-days", ["--redirect-url", redirect, "--valid-days", "-1"]],
    ["fractional valid-days", ["--redirect-url", redirect, "--valid-days", "1.5"]],
    ["empty aspsp", ["--list-only", "--aspsp", ""]],
    ["blank aspsp", ["--list-only", "--aspsp= \t"]],
    ["unknown flag", ["--invented-flag"]],
  ])("refuses %s before network", async (_label, args) => {
    const result = await run(args as string[]);
    expect(result.code).toBe(1);
    expect(result.requests).toHaveLength(0);
  });
  it("refuses an output directory inside the repository before network", async () => {
    const result = await run(["--list-only"], [], { output: root });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("wewnątrz repozytorium");
    expect(result.requests).toHaveLength(0);
  });
  it("refuses an external symlink to the repository before network", async () => {
    const link = join(temp, "repo-link");
    symlinkSync(root, link);
    const result = await run(["--list-only"], [], { output: join(link, "tests", "iskra-probe", "not-created") });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("wewnątrz repozytorium");
    expect(result.requests).toHaveLength(0);
  });
  it("refuses valid-days above the bank's advertised maximum after only GET /aspsps and before auth", async () => {
    const result = await run(["--redirect-url", redirect, "--valid-days", "2"], [catalogue(86400)]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("maximum_consent_validity");
    expect(result.requests).toHaveLength(1);
    expect(result.requests.map(({ path, method }) => ({ path, method }))).toEqual([{ path: "/aspsps", method: "GET" }]);
    expect(result.requests.some(({ path }) => path === "/auth" || path.startsWith("/sessions") || path.startsWith("/accounts"))).toBe(false);
  });
});

describe("Iskra probe fake-fetch I/O and secrecy", () => {
  it("stores every response byte-for-byte outside the repository with directory 0700 and files 0600", async () => {
    const replies = happyResponses();
    // Preserve whitespace, UTF-8 and newline too; parsing/reserialising would differ.
    replies[0]!.base64 = Buffer.from(" \n" + Buffer.from(replies[0]!.base64, "base64").toString() + "\n").toString("base64");
    const result = await run(fullArgs, replies);
    expect(result.code).toBe(0);
    expect(result.requests).toHaveLength(8);
    expect(result.requests[7]!.query).toContain(continuation);
    const dir = runDir(result.output);
    expect(dir.startsWith(root + "/")).toBe(false);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    const log = readFileSync(join(dir, "requests.log"), "utf8");
    // Responses follow request order, not lexicographic file-name order
    // ("balances" sorts before "details"). Read the request log's mapping.
    const names = log.trim().split("\n").map((line) => line.split("\t")[2]!);
    expect(names).toHaveLength(replies.length);
    for (let i = 0; i < replies.length; i++)
      expect(readFileSync(join(dir, names[i]!))).toEqual(Buffer.from(replies[i]!.base64, "base64"));
    for (const name of readdirSync(dir)) expect(statSync(join(dir, name)).mode & 0o777).toBe(0o600);
    expect(log.trim().split("\n")).toHaveLength(8);
    expectNoSecrets(result.text + log, result.requests);
    for (const value of ["Zofia Fikcyjna", "76543.21", "2031-02-17", "Invented private purchase canary"])
      expect(result.text + log).not.toContain(value);
    expect(result.stdout).toContain("transakcje: 2");
  });

  it("--list-only performs exactly one fake catalogue call", async () => {
    const result = await run(["--list-only"], [catalogue()]);
    expect(result.code).toBe(0);
    expect(result.requests.map((r) => r.path)).toEqual(["/aspsps"]);
    expectNoSecrets(result.text, result.requests);
  });

  it.each(["http", "invalid-json", "network", "body-read"])("never logs secrets on %s failure and preserves received raw bytes", async (failure) => {
    const secretBody = [appId, sessionId, uid, iban, pem, "eyJfake.eyJpayload.fakeSignature"].join("\n");
    const bytes = Buffer.concat([Buffer.from(secretBody), Buffer.from([0xff, 0x00, 0x80])]);
    const reply: Reply = { path: "/aspsps", base64: bytes.toString("base64"), status: failure === "http" ? 503 : 200 };
    if (failure === "network") reply.throw = secretBody;
    if (failure === "body-read") reply.bodyError = secretBody;
    const result = await run(["--list-only"], [reply]);
    expect(result.code).toBe(1);
    expect(result.requests).toHaveLength(1);
    const dir = runDir(result.output);
    const files = readdirSync(dir);
    const log = files.includes("requests.log") ? readFileSync(join(dir, "requests.log"), "utf8") : "";
    expectNoSecrets(result.text + log, result.requests);
    if (failure === "http" || failure === "invalid-json") {
      expect(readFileSync(join(dir, "01-aspsps.txt"))).toEqual(bytes);
      expect(result.stderr).toContain("Zapisano już 1 plików");
    } else expect(files).toEqual([]);
  });

  it("never logs session id or account uid when a later HTTP request fails", async () => {
    const replies = happyResponses();
    replies[3] = response(`/sessions/${sessionId}`, { error: `${sessionId} ${uid} ${iban}` }, 500);
    const result = await run(fullArgs, replies);
    expect(result.code).toBe(1);
    expect(result.requests).toHaveLength(4);
    expect(result.stderr).toContain("Zapisano już 4 plików");
    expectNoSecrets(result.text + readFileSync(join(runDir(result.output), "requests.log"), "utf8"), result.requests);
  });

  it("refuses an invalid invented private key without logging it or calling fetch", async () => {
    const key = join(temp, "bad-key.pem");
    const badConfig = join(temp, "bad-key.env");
    writeFileSync(key, "INVENTED_PRIVATE_KEY_CANARY");
    writeFileSync(badConfig, `EB_APP_ID=${appId}\nEB_KEY_PATH=${key}\n`);
    const result = await run(["--list-only"], [], { config: badConfig });
    expect(result.code).toBe(1);
    expect(result.requests).toHaveLength(0);
    expect(result.text).not.toContain("INVENTED_PRIVATE_KEY_CANARY");
    expectNoSecrets(result.text, result.requests);
  });

  it("does not echo a secret supplied as an unknown flag", async () => {
    const result = await run([`--${iban}`]);
    expect(result.code).toBe(1);
    expect(result.requests).toHaveLength(0);
    expectNoSecrets(result.text, result.requests);
  });

  it("does not echo a session-shaped secret in a bank redirect error", async () => {
    const result = await run(fullArgs, happyResponses().slice(0, 2), { bankError: sessionId });
    expect(result.code).toBe(1);
    expect(result.requests).toHaveLength(2);
    expectNoSecrets(result.text, result.requests);
  });

  it.each(["access_denied", "invalid_request", "invalid_scope", "server_error", "temporarily_unavailable",
    "unauthorized_client", "unsupported_response_type"])("prints only the OAuth error code %s, not error_description", async (bankError) => {
    const result = await run(fullArgs, happyResponses().slice(0, 2), { bankError, errorDescription: `${iban} ${sessionId}` });
    expect(result.code).toBe(1);
    expect(result.requests.map((r) => r.path)).toEqual(["/aspsps", "/auth"]);
    expect(result.stderr).toContain(`error=${bankError},`);
    expectNoSecrets(result.text + readFileSync(join(runDir(result.output), "requests.log"), "utf8"), result.requests);
  });

  it.each(["lena_testowa", "ACCESS_DENIED", "access_denied_lena", "access_denied\n", "invalid_client", "PL00112233445566778899001122"])(
    "withholds unlisted redirect error %s", async (bankError) => {
      const result = await run(fullArgs, happyResponses().slice(0, 2), { bankError, errorDescription: sessionId });
      expect(result.code).toBe(1);
      expect(result.requests).toHaveLength(2);
      expect(result.stderr).toContain("error=(inny kod)");
      expect(result.text).not.toContain(bankError);
      expectNoSecrets(result.text, result.requests);
    },
  );

  it("does not print an unlisted session status in the actual CLI", async () => {
    const replies = happyResponses().slice(0, 4);
    replies[3] = response(`/sessions/${sessionId}`, { status: "LENA_TESTOWA" });
    const result = await run(fullArgs, replies);
    expect(result.code).toBe(1);
    expect(result.requests).toHaveLength(4);
    expect(result.text).toContain("Sesja: status (inna wartość)");
    expect(result.text).not.toContain("LENA_TESTOWA");
    expectNoSecrets(result.text, result.requests);
  });

  it("does not echo an IBAN pasted as an unmatched --aspsp value", async () => {
    const result = await run(["--list-only", "--aspsp", iban], [catalogue()]);
    expect(result.code).toBe(1);
    expect(result.requests.map((r) => r.path)).toEqual(["/aspsps"]);
    expectNoSecrets(result.text, result.requests);
  });
});
