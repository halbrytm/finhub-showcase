// Observe real SQL sent by the CLI, without recording parameters, credentials or modifying it.
import { registerHooks } from "node:module";
const original = import.meta.resolve("postgres");
const wrapper = `
  import postgres from ${JSON.stringify(original)};
  import { appendFileSync } from 'node:fs';
  export default function observed(url, options) {
    return postgres(url, { ...options, debug: (_connection, query) => {
      appendFileSync(process.env.FINHUB_B6_SQL_TRACE, JSON.stringify(query) + '\\n');
    }});
  }
`;
registerHooks({
  resolve(specifier, context, nextResolve) {
    return specifier === "postgres"
      ? { url: `data:text/javascript,${encodeURIComponent(wrapper)}`, shortCircuit: true }
      : nextResolve(specifier, context);
  },
});
