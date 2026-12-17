// A preload, not a server: no native fetch is retained or called. Every URL
// is answered in memory (or rejected). All inputs and recorded tokens are fake.
import { appendFileSync, readFileSync } from "node:fs";
// Permissions must hold even when the owner's shell has a permissive umask.
process.umask(0);
const fixture = JSON.parse(readFileSync(process.env.ING_TEST_SCENARIO, "utf8"));
globalThis.fetch = async (url, options = {}) => {
  const path = new URL(url).pathname;
  const body = options.body ? JSON.parse(options.body) : undefined;
  appendFileSync(process.env.ING_TEST_TRACE, JSON.stringify({
    path, query: new URL(url).search, method: options.method,
    authorization: options.headers?.Authorization, body,
  }) + "\n", { mode: 0o600 });
  const response = fixture.responses.shift();
  if (!response || response.path !== path) throw new Error("Unconfigured fake request; native network is disabled");
  if (response.throw) throw new Error(response.throw);
  if (response.bodyError) return { status: 200, arrayBuffer: async () => { throw new Error(response.bodyError); } };
  return new Response(Buffer.from(response.base64, "base64"), { status: response.status ?? 200 });
};
