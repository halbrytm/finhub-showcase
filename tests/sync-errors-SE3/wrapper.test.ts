/** Original Deno entrypoint executed in a Node VM; imports are I/O stubs. No copied handler logic.
 * The injected monotonic clock proves the post-run guard/order without waiting 125 real seconds.
 * Full real-persistence and real delivery paths are in function.test.ts.
 */
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { expect, it } from "vitest";
import * as deadline from "../../supabase/functions/_shared/eb/deadline.ts";

async function execute(elapsed: number, failWrite = false, failAfterPush = false) {
  const events: string[] = [];
  const logs: string[] = [];
  let handler!: (r: Request) => Promise<Response>;
  const finished = { runId: "invented-run", status: "failed", pagesFetched: 0, connectionOutcomes: [], accessesClaimed: 0, successfulConnectionIds: failWrite ? ["good"] : [] };
  function query(table: string) {
    let isSuccess = false;
    const q: Record<string, unknown> = {};
    for (const method of ["eq", "lt", "select", "order", "limit", "range"]) q[method] = () => q;
    q.update = (value: Record<string, unknown>) => {
      isSuccess = "last_successful_sync_at" in value;
      events.push(`write:${table}:${Object.keys(value).join(",")}`);
      return q;
    };
    q.then = (resolve: (v: unknown) => void) => resolve({ error: failWrite && isSuccess ? { message: "invented write failure" } : null, data: [] });
    return q;
  }
  const client = {
    from: query,
    rpc: async () => ({ data: true, error: null }),
  };
  let clockReads = 0;
  const modules: Record<string, unknown> = {
    "npm:@supabase/supabase-js@2.116.0": { createClient: () => client },
    "../_shared/eb/callerAuth.ts": { checkSyncTrigger: () => "allowed", SYNC_TRIGGER_ENV_VAR: "trigger", SYNC_TRIGGER_HEADER: "trigger" },
    "../_shared/eb/deadline.ts": { ...deadline, monotonicElapsedMs: () => () => {
      if (failAfterPush && ++clockReads === 2) throw new Error("invented post-step fault");
      return elapsed;
    } },
    "../_shared/eb/jwt.ts": { signApplicationJwt: async () => "invented-token" },
    "../_shared/eb/syncRun.ts": {
      abandonCutoff: () => new Date("2026-01-01"),
      runSync: async () => { events.push("run-recorded"); return finished; },
    },
    "../_shared/notify/fromSync.ts": {
      newSyncNotifyTrack: () => ({}),
      notifyAfterSync: async () => { events.push("ordinary-push"); return { outcome: "nothing_inserted" }; },
    },
    "../_shared/notify/syncFailure.ts": {
      notifyAfterSyncFailure: async ({ runId }: { runId: string }) => {
        expect(runId).toBe("invented-run");
        events.push("failure-push");
        return { outcome: "nothing_to_send" };
      },
    },
    "../_shared/pairs/run.ts": { runOwnTransferPairing: async () => { events.push("pairing"); } },
  };
  const source = readFileSync(new URL("../../supabase/functions/sync/index.ts", import.meta.url), "utf8");
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  runInNewContext(js, {
    exports: {}, require: (name: string) => modules[name] ?? {}, Request, Response, Date,
    Deno: { env: { get: (name: string) => name === "HOLDS_ENABLED" ? "false" : "invented" }, serve: (fn: typeof handler) => { handler = fn; } },
    console: { log: (s: string) => logs.push(s), error: (s: string) => logs.push(s) },
  });
  const response = await handler(new Request("http://local.invalid", { method: "POST", body: "{}" }));
  return { response, events, logs, finished };
}

it.each([125001, 140000])("near-spent budget at %i ms: log skipped failure-push step, return the recorded run unchanged", async (ms) => {
  const f = await execute(ms);
  expect(f.events).toContain("run-recorded");
  expect(f.events).not.toContain("failure-push");
  expect(f.logs.map((l) => JSON.parse(l))).toContainEqual({ event: "sync post-run step skipped for time", step: "sync_failure_notifications" });
  expect(f.response.status).toBe(200);
  expect(await f.response.json()).toMatchObject({ status: "failed", connectionOutcomes: [] });
});
it("at 125000 ms the failure-push step starts, first among optional steps", async () => {
  const f = await execute(125000);
  expect(f.response.status).toBe(200);
  expect(f.events.filter((e) => ["failure-push", "pairing", "ordinary-push"].includes(e))).toEqual(["failure-push", "pairing", "ordinary-push"]);
});
it("catch path after successful-connection write refusal reaches failure pushes exactly once", async () => {
  const f = await execute(1000, true);
  expect(f.response.status).toBe(500);
  expect(f.events.filter((e) => e === "failure-push")).toHaveLength(1);
  expect(f.events).not.toContain("ordinary-push");
});


it("a throw after the first failure-push step enters catch without running that step twice", async () => {
  const f = await execute(1000, false, true);
  expect(f.response.status).toBe(500);
  expect(f.events.filter((e) => e === "failure-push")).toHaveLength(1);
});
