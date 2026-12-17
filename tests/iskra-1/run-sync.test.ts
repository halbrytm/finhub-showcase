/** #156 refactor regression: executable CLI contract, no DB; fail-closed
 * fetch preload and invented credentials. Never touches owner configuration. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
function cli(args: string[], response: { status?: number; body?: unknown; text?: string } = {
  body: { status: "completed", pagesFetched: 2, accessesClaimed: 1, connectionOutcomes: [] },
}, missing?: string) {
  const home = mkdtempSync(join(tmpdir(), "finhub-iskra-cli-"));
  try {
    const scenario = join(home, "scenario.json"), log = join(home, "requests.jsonl");
    writeFileSync(scenario, JSON.stringify({ sync: response })); writeFileSync(log, "");
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: home,
      FINHUB_SYNC_FUNCTIONS_URL: "http://sync.invalid/functions/v1", FINHUB_SYNC_API_KEY: "invented-cli-key", SYNC_TRIGGER_SECRET: "invented-cli-trigger",
      FINHUB_TEST_SCENARIO: scenario, FINHUB_TEST_REQUEST_LOG: log,
    };
    if (missing) delete env[missing];
    const result = spawnSync(process.execPath, ["--import", join(process.cwd(), "tests/bootstrap/fetch-stub.mjs"), "scripts/run-sync/index.ts", ...args], { env, encoding: "utf8", timeout: 5000 });
    const entries = readFileSync(log, "utf8").trim().split("\n").map(l => JSON.parse(l));
    expect(entries.some(e => e.kind === "stub-loaded")).toBe(true);
    return { ...result, requests: entries.filter(e => e.kind === "request") };
  } finally { rmSync(home, { recursive: true, force: true }); }
}
it.each([[], ["--connection-id", "invented-id"], ["--connection-id=invented-id"]].map(args => ({ args })))("run-sync: arguments $args preserve request, exact output and zero exit", ({ args }) => {
  const out = cli(args), selected = args.length > 0;
  expect(out.status).toBe(0); expect(out.stderr).toBe("");
  expect(out.requests).toEqual([expect.objectContaining({ method: "POST", body: selected ? { connection_id: "invented-id" } : {} })]);
  expect(out.stdout).toBe(`Wywołuję http://sync.invalid/functions/v1/sync ${selected ? "dla połączenia invented-id." : "dla wszystkich aktywnych połączeń."}\nWynik: status=completed, pobrane strony=2, wykorzystane dostępy=1\n[]\n`);
});
it.each(["failed", "nothing_synced"])("run-sync: %s preserves printed status and exit 1", status => {
  const out = cli([], { body: { status, pagesFetched: 0, accessesClaimed: 0, connectionOutcomes: [] } });
  expect(out.status).toBe(1); expect(out.stdout).toContain(`status=${status}`); expect(out.stderr).toBe("");
});
it.each([["--connection-id"], ["--connection-id="], ["--unknown"]].map(args => ({ args })))("run-sync: malformed arguments $args fail before HTTP", ({ args }) => {
  const out = cli(args); expect(out.status).toBe(1); expect(out.requests).toEqual([]); expect(out.stderr).toMatch(/wymaga wartości|Nieznany argument/);
});
it.each(["FINHUB_SYNC_API_KEY", "SYNC_TRIGGER_SECRET"])("run-sync: absent %s fails without HTTP or printing keys", missing => {
  const out = cli([], undefined, missing); expect(out.status).toBe(1); expect(out.requests).toEqual([]); expect(out.stderr).toContain(missing);
  expect((out.stdout + out.stderr).includes("invented-cli-key")).toBe(false);
  expect((out.stdout + out.stderr).includes("invented-cli-trigger")).toBe(false);
});
it.each([{ status: 503, text: "invented unavailable" }, { text: "not JSON" }])("run-sync: bad reply %j fails loudly with exit 1", response => {
  const out = cli([], response); expect(out.status).toBe(1); expect(out.requests).toHaveLength(1); expect(out.stderr).toMatch(/HTTP 503|nie jest poprawnym JSON-em/);
});
