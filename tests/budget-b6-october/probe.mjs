// Test-only observation: SQL pause points, no query parameters or connection URL logged.
import { registerHooks } from 'node:module';
const original = import.meta.resolve('postgres');
const wrapper = `
import postgres from ${JSON.stringify(original)};
import { existsSync, writeFileSync } from 'node:fs';
export default function observed(url, options) {
  return postgres(url, { ...options, debug: (_connection, query) => {
    const point = process.env.OCTOBER_PAUSE;
    const hit = point === 'write' ? /update public.budget_line_months as m/.test(query)
      : point === 'plan' && /select id, status from public.budget_plans/.test(query);
    if (hit) {
      writeFileSync(process.env.OCTOBER_READY, 'ready');
      const until = Date.now() + 15000;
      while (!existsSync(process.env.OCTOBER_RELEASE)) {
        if (Date.now() > until) throw Error('test pause timed out');
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
      }
    }
  }});
}
`;
registerHooks({ resolve(specifier, context, nextResolve) {
  return specifier === 'postgres' ? { url: 'data:text/javascript,' + encodeURIComponent(wrapper), shortCircuit: true }
    : nextResolve(specifier, context);
}});
