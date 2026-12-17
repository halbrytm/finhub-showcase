// Test-only observation (round 2): pause the CLI immediately before the first query whose SQL
// matches OCTOBER_PAUSE_RE and, when OCTOBER_PAUSE_PARAM is set, one of whose parameters equals it.
// Nothing is logged: no query text, no parameters, no connection URL.
import { registerHooks } from 'node:module';
const original = import.meta.resolve('postgres');
const wrapper = `
import postgres from ${JSON.stringify(original)};
import { existsSync, writeFileSync } from 'node:fs';
let done = false;
export default function observed(url, options) {
  return postgres(url, { ...options, debug: (_connection, query, parameters) => {
    if (done) return;
    const re = new RegExp(process.env.OCTOBER_PAUSE_RE);
    const want = process.env.OCTOBER_PAUSE_PARAM;
    if (!re.test(query)) return;
    if (want !== undefined && !(parameters ?? []).some((p) => String(p) === want)) return;
    done = true;
    writeFileSync(process.env.OCTOBER_READY, 'ready');
    const until = Date.now() + 20000;
    while (!existsSync(process.env.OCTOBER_RELEASE)) {
      if (Date.now() > until) throw Error('test pause timed out');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }});
}
`;
registerHooks({ resolve(specifier, context, nextResolve) {
  return specifier === 'postgres' ? { url: 'data:text/javascript,' + encodeURIComponent(wrapper), shortCircuit: true }
    : nextResolve(specifier, context);
}});
