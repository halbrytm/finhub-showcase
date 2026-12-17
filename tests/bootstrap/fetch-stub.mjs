/**
 * Preloaded into the bootstrap script's process with `node --import`, before
 * the script's own module graph runs, so that `globalThis.fetch` is replaced
 * before the first Enable Banking call.
 *
 * Why a preload and not a mock inside Vitest: the thing under test is an
 * executable I/O shell whose `main()` runs at import time, and whose base URL
 * is a module constant. The only way to exercise it without restructuring it
 * is to run it as a process with the network taken away. Taking it away is the
 * point — no test in this repository may ever reach the real Enable Banking
 * API, which sits in front of two real bank accounts.
 *
 * Every canned response is invented. The application id, the private key, the
 * session ids and the account uids are all generated or made up by the test.
 */
import { appendFileSync, readFileSync } from "node:fs";

const scenarioPath = process.env["FINHUB_TEST_SCENARIO"];
const logPath = process.env["FINHUB_TEST_REQUEST_LOG"];
if (!scenarioPath || !logPath) {
  throw new Error("fetch-stub.mjs: FINHUB_TEST_SCENARIO and FINHUB_TEST_REQUEST_LOG are required");
}

const scenario = JSON.parse(readFileSync(scenarioPath, "utf8"));

function record(entry) {
  appendFileSync(logPath, `${JSON.stringify(entry)}\n`);
}

record({ kind: "stub-loaded" });

globalThis.fetch = async (input, init = {}) => {
  const rawUrl = typeof input === "string" ? input : String(input);
  const method = init.method ?? "GET";

  let parsedBody = null;
  if (typeof init.body === "string") {
    try {
      parsedBody = JSON.parse(init.body);
    } catch {
      parsedBody = { unparseable: init.body };
    }
  }

  const headers = init.headers ?? {};
  const authorization = typeof headers["Authorization"] === "string" ? headers["Authorization"] : null;

  const path = new URL(rawUrl).pathname;
  record({ kind: "request", method, url: rawUrl, path, body: parsedBody, authorization });

  let step = "unknown";
  if (method === "POST" && path === "/auth") step = "auth";
  else if (method === "POST" && path === "/sessions") step = "sessionsPost";
  else if (method === "GET" && path.startsWith("/sessions/")) step = "sessionsGet";
  else if (method === "POST" && path === "/functions/v1/sync") step = "sync";

  const canned = scenario[step];
  if (!canned) {
    return new Response(JSON.stringify({ stub: `no canned response for ${method} ${path}` }), {
      status: 599,
      headers: { "content-type": "application/json" },
    });
  }

  let body = canned.body;
  // The authorisation URL the bank would show carries the `state` the caller
  // sent, exactly as a real redirect does. Echoing it is what lets the test
  // paste back a redirect whose state matches the one this run generated.
  if (step === "auth" && body && typeof body === "object" && typeof body.url === "string") {
    const state = parsedBody && typeof parsedBody.state === "string" ? parsedBody.state : "";
    body = { ...body, url: `${body.url}?state=${encodeURIComponent(state)}` };
  }

  const text = typeof canned.text === "string" ? canned.text : JSON.stringify(body ?? null);
  return new Response(text, {
    status: canned.status ?? 200,
    headers: { "content-type": "application/json" },
  });
};
