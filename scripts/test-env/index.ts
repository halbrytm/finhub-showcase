#!/usr/bin/env node
/**
 * Test-environment bootstrap for the Enable Banking sync tests — wired as
 * `pretest` in package.json, so `npm test` runs it before Vitest starts.
 *
 * `tests/sync/eb-fetch.test.ts` calls the real `sync` Edge Function over
 * HTTP, and that function refuses to run without four environment
 * variables — `EB_APP_ID`, `EB_PRIVATE_KEY_PEM`, `EB_BASE_URL`, and (since
 * the .ai/review/1.4-caller-gate.md correction) `SYNC_TRIGGER_SECRET` —
 * which the local Supabase stack injects into the edge-runtime container
 * only at `supabase start`, from `supabase/functions/.env` (gitignored, so
 * a fresh checkout never has it). Without them the function answers
 * `500 Server misconfigured` and every end-to-end test fails — not because
 * they are wrong, but because nothing ever put the environment in place.
 * This script is that missing piece, so `npm test` is green from a clean
 * checkout with no manual step and no knowledge that has to live in
 * someone's head.
 *
 * What it does, only when needed (no-op otherwise, see `environmentReady`
 * below):
 *   1. Generates a throwaway RSA keypair locally (`node:crypto`, PKCS#8
 *      PEM) and a throwaway `SYNC_TRIGGER_SECRET`. Invented values only —
 *      this never reads `~/.config/finhub/`.
 *   2. Confirms `supabase/functions/.env` is actually covered by
 *      `.gitignore` before writing anything there, rather than assuming it.
 *   3. Finds an address the edge-runtime container can reach the host's
 *      fixed test-stub port on (`STUB_PORT` in eb-fetch.test.ts), by
 *      actually opening that port and having the container connect to it —
 *      not by assuming `host.docker.internal` resolves here.
 *   4. Writes `supabase/functions/.env` with the four variables, and (#150 P4) the three the
 *      `notify-checks` function reads: a throwaway VAPID key (`VAPID_PRIVATE_JWK`), an invented
 *      `VAPID_SUBJECT`, and `NOTIFY_EXTRA_PUSH_ORIGINS` — the one origin of a local push listener a
 *      test binds on the host (`PUSH_LISTENER_PORT`), so the function's sends reach a test and never
 *      a real push service. Production never has that variable.
 *   5. Restarts the local stack (`supabase stop` + `start`), because those
 *      variables are read once at container start, not per request —
 *      `db:reset` alone would leave the old container running with the old
 *      (missing) environment. Mirrors `npm run db:restart` in package.json.
 *
 * I/O only, dependency-free (`node:*` builtins only), following the shape
 * of scripts/bootstrap-connection/index.ts.
 */
import { execFile, execFileSync } from "node:child_process";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { createServer as createTcpServer } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

// Must match tests/sync/eb-fetch.test.ts's STUB_PORT exactly — that file
// binds its in-process bank stub on this fixed port.
const STUB_PORT = 54390;

// #150 P4: the port a test's local push listener binds on the host; `notify-checks` may send to
// exactly `http://<reachable host>:PUSH_LISTENER_PORT` (NOTIFY_EXTRA_PUSH_ORIGINS) and to nothing
// else outside `*.push.apple.com`. Tests that receive the function's pushes bind this port.
const PUSH_LISTENER_PORT = 54391;

// An invented VAPID contact for the local stack only.
const THROWAWAY_VAPID_SUBJECT = "mailto:push-test@example.invalid";

// Tried in order. Verified empirically on this OrbStack setup (2026-09-19)
// that `host.docker.internal` resolves and connects from the edge-runtime
// container; `host.orb.internal` is OrbStack's own equivalent and is kept
// as a fallback rather than assumed away, per the brief.
const HOST_CANDIDATES = ["host.docker.internal", "host.orb.internal"];

// This project's container only (`project_id` in supabase/config.toml). A bare `supabase_edge_runtime_`
// also matched RekoHub's container when its stack ran (2026-11-13), and the env check read the wrong one.
const CONTAINER_NAME_FILTER = "^supabase_edge_runtime_FinHubClaude$";
const PROBE_TIMEOUT_MS = 3_000;

const PROJECT_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const ENV_PATH = join(PROJECT_ROOT, "supabase", "functions", ".env");
const SUPABASE_BIN = join(PROJECT_ROOT, "node_modules", ".bin", "supabase");

class SetupFailure extends Error {}

function fail(message: string): never {
  throw new SetupFailure(message);
}

// ---------------------------------------------------------------------------
// Docker / the running stack
// ---------------------------------------------------------------------------

// Docker on demand (owner, 2026-11-13; docs/decisions/2026-11-13-docker-on-demand.md): OrbStack and
// the stack are stopped between working sessions, so a test run brings up whatever it needs itself.
const ORBSTACK_WAIT_MS = 120_000;

function dockerAnswers(): boolean {
  try {
    execFileSync("docker", ["info"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function ensureDocker(): void {
  if (dockerAnswers()) return;
  console.log("test-env: Docker is not answering — starting OrbStack.");
  try {
    execFileSync("open", ["-a", "OrbStack"], { stdio: "ignore" });
  } catch {
    fail("Docker (OrbStack) is not running and `open -a OrbStack` failed. Start OrbStack, then run `npm test` again.");
  }
  const deadline = Date.now() + ORBSTACK_WAIT_MS;
  while (!dockerAnswers()) {
    if (Date.now() > deadline) fail(`OrbStack did not answer within ${ORBSTACK_WAIT_MS / 1000} s.`);
    execFileSync("sleep", ["3"]);
  }
}

function edgeRuntimeContainer(): string | undefined {
  const output = execFileSync(
    "docker",
    ["ps", "--filter", `name=${CONTAINER_NAME_FILTER}`, "--format", "{{.Names}}"],
    { encoding: "utf8" },
  );
  return output.split("\n").map((line) => line.trim()).find((line) => line.length > 0);
}

function findEdgeRuntimeContainer(): string {
  ensureDocker();
  let containerName = edgeRuntimeContainer();
  if (!containerName) {
    // Stopped, or partly up (a missing edge runtime with the rest running was seen 2026-11-13):
    // stop + start this project's stack only, never another project's.
    console.log("test-env: the local Supabase stack is not running — starting it (about a minute).");
    restartStack();
    containerName = edgeRuntimeContainer();
    if (!containerName) fail("`supabase start` finished but the edge-runtime container is still missing.");
  }
  return containerName;
}

function readContainerEnv(containerName: string): Map<string, string> {
  let output: string;
  try {
    output = execFileSync("docker", ["exec", containerName, "env"], { encoding: "utf8" });
  } catch {
    fail(`Could not read the environment of container "${containerName}".`);
  }
  const env = new Map<string, string>();
  for (const line of output.split("\n")) {
    const separatorIndex = line.indexOf("=");
    if (separatorIndex <= 0) continue;
    env.set(line.slice(0, separatorIndex), line.slice(separatorIndex + 1));
  }
  return env;
}

/**
 * True only when the container already carries usable EB_* variables
 * pointing at the fixed test stub, and a non-empty SYNC_TRIGGER_SECRET.
 * The latter is checked explicitly and separately from the EB_* checks
 * below: a container started before the .ai/review/1.4-caller-gate.md
 * correction landed would otherwise look "ready" forever — every EB_*
 * variable it already has would still satisfy the checks above, so
 * `sync`'s own gate would answer 500 "Server misconfigured" to every
 * end-to-end test, which reads as a code defect rather than as the stale
 * container it actually is.
 */
function environmentReady(env: Map<string, string>): boolean {
  const appId = env.get("EB_APP_ID");
  const privateKeyPem = env.get("EB_PRIVATE_KEY_PEM");
  const baseUrl = env.get("EB_BASE_URL");
  const syncTriggerSecret = env.get("SYNC_TRIGGER_SECRET");
  if (!appId || appId.length === 0) return false;
  if (!privateKeyPem || !privateKeyPem.includes("BEGIN PRIVATE KEY")) return false;
  if (!baseUrl) return false;
  if (!syncTriggerSecret || syncTriggerSecret.length === 0) return false;
  const expected = HOST_CANDIDATES.map((host) => `http://${host}:${STUB_PORT}`);
  if (!expected.includes(baseUrl)) return false;
  // #150 P4: notify-checks' three, the listener origin on the same host as the bank stub.
  const vapidJwk = env.get("VAPID_PRIVATE_JWK");
  if (!vapidJwk || !vapidJwk.includes('"kty":"EC"')) return false;
  if (env.get("VAPID_SUBJECT") !== THROWAWAY_VAPID_SUBJECT) return false;
  const host = new URL(baseUrl).hostname;
  return env.get("NOTIFY_EXTRA_PUSH_ORIGINS") === `http://${host}:${PUSH_LISTENER_PORT}`;
}

// ---------------------------------------------------------------------------
// Reachability probe — proves the address works rather than assuming it
// ---------------------------------------------------------------------------

/**
 * Binds a one-shot TCP listener on the host's STUB_PORT (the same port and
 * bind shape the real test stub uses) and asks the container to connect to
 * `host` and read a token back, over `/dev/tcp` (bash is present in the
 * edge-runtime image; curl/wget/nc are not). Success means a real
 * connection round-tripped, not just that a name resolved.
 *
 * Uses the async `execFile`, not `execFileSync`: this process is both the
 * TCP server the container connects to and the one waiting on `docker
 * exec`. The synchronous form blocks this process's event loop for the
 * whole child-process call, so the server could never accept the
 * container's connection — a self-deadlock resolved only by the timeout.
 */
async function probeHostFromContainer(containerName: string, host: string): Promise<boolean> {
  const token = `probe-${randomBytes(8).toString("hex")}`;
  return new Promise<boolean>((resolve) => {
    const server = createTcpServer((socket) => {
      socket.end(token);
    });
    server.once("error", () => resolve(false));
    server.listen(STUB_PORT, "0.0.0.0", () => {
      execFileAsync(
        "docker",
        ["exec", containerName, "bash", "-c", `exec 3<>/dev/tcp/${host}/${STUB_PORT} && cat <&3`],
        { encoding: "utf8", timeout: PROBE_TIMEOUT_MS },
      )
        .then(({ stdout }) => {
          server.close(() => resolve(stdout.trim() === token));
        })
        .catch(() => {
          server.close(() => resolve(false));
        });
    });
  });
}

async function findReachableHost(containerName: string): Promise<string> {
  const tried: string[] = [];
  for (const host of HOST_CANDIDATES) {
    tried.push(host);
    // Candidates are tried one at a time on purpose: they share STUB_PORT.
    const reachable = await probeHostFromContainer(containerName, host);
    if (reachable) return host;
  }
  fail(
    `Could not reach the host's port ${STUB_PORT} from container "${containerName}" via any of: ` +
      `${tried.join(", ")}. Confirm port ${STUB_PORT} is free on the host and that OrbStack's ` +
      "container networking is up.",
  );
}

// ---------------------------------------------------------------------------
// Throwaway credentials
// ---------------------------------------------------------------------------

interface ThrowawayCredentials {
  appId: string;
  privateKeyPemSingleLine: string;
  syncTriggerSecret: string;
  /** A throwaway P-256 private JWK, as JSON on one line (the shape scripts/vapid-keys/ writes). */
  vapidPrivateJwk: string;
}

/** Invented values only — never reads ~/.config/finhub/. */
function generateThrowawayCredentials(): ThrowawayCredentials {
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  // The shared JWT signer (supabase/functions/_shared/eb/jwt.ts) strips all
  // whitespace and the BEGIN/END markers before decoding, so the PEM needs
  // no internal newlines — collapsing to one line sidesteps any ambiguity
  // in how the Supabase CLI's .env parser would handle a multi-line value.
  const privateKeyPemSingleLine = privateKey.replace(/\n/g, "");
  return {
    appId: `throwaway-test-app-${randomBytes(6).toString("hex")}`,
    privateKeyPemSingleLine,
    // D-GATE-E (.ai/review/1.4-caller-gate.md): the sync's own gate, read
    // by supabase/functions/sync/index.ts as SYNC_TRIGGER_SECRET and
    // compared against the X-Finhub-Sync-Trigger header. Invented and
    // local only, exactly like appId above — never the real bank
    // credentials, never derived from anything in ~/.config/finhub/.
    syncTriggerSecret: `throwaway-sync-trigger-${randomBytes(24).toString("hex")}`,
    vapidPrivateJwk: throwawayVapidJwk(),
  };
}

/** #150 P4: a throwaway VAPID key for the local stack — never ~/.config/finhub/vapid.json. */
function throwawayVapidJwk(): string {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = privateKey.export({ format: "jwk" });
  return JSON.stringify({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d });
}

// ---------------------------------------------------------------------------
// Writing supabase/functions/.env
// ---------------------------------------------------------------------------

function confirmEnvPathIsIgnored(): void {
  try {
    execFileSync("git", ["check-ignore", "-q", ENV_PATH], { cwd: PROJECT_ROOT });
  } catch {
    fail(
      `Refusing to write ${ENV_PATH}: it is not covered by .gitignore. Fix .gitignore before ` +
        "running this again — generated credentials must never be trackable.",
    );
  }
}

function writeEnvFile(credentials: ThrowawayCredentials, host: string): void {
  const lines = [
    "# Generated by scripts/test-env — throwaway credentials for the local test stub only.",
    "# Invented values, never read from ~/.config/finhub/. Safe to delete; `npm test` regenerates it.",
    `EB_APP_ID="${credentials.appId}"`,
    `EB_PRIVATE_KEY_PEM="${credentials.privateKeyPemSingleLine}"`,
    `EB_BASE_URL="http://${host}:${STUB_PORT}"`,
    `SYNC_TRIGGER_SECRET="${credentials.syncTriggerSecret}"`,
    // Single quotes: the value is JSON, and a single-quoted .env value is taken literally.
    `VAPID_PRIVATE_JWK='${credentials.vapidPrivateJwk}'`,
    `VAPID_SUBJECT="${THROWAWAY_VAPID_SUBJECT}"`,
    `NOTIFY_EXTRA_PUSH_ORIGINS="http://${host}:${PUSH_LISTENER_PORT}"`,
    "",
  ];
  writeFileSync(ENV_PATH, lines.join("\n"));
}

// ---------------------------------------------------------------------------
// Restarting the stack
// ---------------------------------------------------------------------------

function restartStack(): void {
  if (!existsSync(SUPABASE_BIN)) {
    fail(`Supabase CLI not found at ${SUPABASE_BIN}. Run \`npm install\` first.`);
  }
  try {
    execFileSync(SUPABASE_BIN, ["stop"], { cwd: PROJECT_ROOT, stdio: ["ignore", "pipe", "pipe"] });
    execFileSync(SUPABASE_BIN, ["start"], { cwd: PROJECT_ROOT, stdio: ["ignore", "pipe", "pipe"] });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    fail(`\`supabase stop\`/\`start\` failed while restarting the stack: ${detail}`);
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const containerName = findEdgeRuntimeContainer();
  const currentEnv = readContainerEnv(containerName);

  if (environmentReady(currentEnv)) {
    // No-op: the normal case, and it costs nothing beyond the two `docker`
    // calls above.
    return;
  }

  confirmEnvPathIsIgnored();
  const host = await findReachableHost(containerName);
  const credentials = generateThrowawayCredentials();
  writeEnvFile(credentials, host);
  restartStack();

  console.log(
    `test-env: wrote throwaway EB_* credentials, a throwaway SYNC_TRIGGER_SECRET and a throwaway ` +
      `VAPID key to supabase/functions/.env (EB_BASE_URL=http://${host}:${STUB_PORT}, ` +
      `NOTIFY_EXTRA_PUSH_ORIGINS=http://${host}:${PUSH_LISTENER_PORT}) and restarted the ` +
      "local Supabase stack.",
  );
}

main().catch((error) => {
  if (error instanceof SetupFailure) {
    console.error(`test-env: ${error.message}`);
  } else {
    console.error("test-env: unexpected error:", error);
  }
  process.exitCode = 1;
});
