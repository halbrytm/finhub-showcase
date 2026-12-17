/** Fix #49 audit: a key-filtered read must not silently accept a full PostgREST page. */
import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

// Vitest intentionally does not resolve Next's @/ alias. Transpile this one module in isolation;
// its imports are inert for readMerchant, and no app I/O or real data enters this test.
const path = fileURLToPath(new URL("../../src/lib/transakcje/merchant-state.ts", import.meta.url));
const compiled = ts.transpileModule(readFileSync(path, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const loaded: { exports: Record<string, unknown> } = { exports: {} };
new Function("require", "module", "exports", compiled)(() => ({}), loaded, loaded.exports);
const readMerchant = loaded.exports.readMerchant as (client: unknown, key: string) => Promise<unknown>;

it("refuses an ambiguous 1000-row single-merchant read instead of treating it as complete", async () => {
  const rows = Array.from({ length: 1000 }, (_, i) => ({
    merchant_key: "INVENTED MERCHANT",
    title_key: `INVENTED TITLE ${i}`,
    category_id: "00000000-0000-4000-8000-000000000001",
    origin: "import",
  }));
  const client = {
    from(table: string) {
      return {
        select() {
          if (table === "merchant_categories") {
            return { eq: async () => ({ data: rows, error: null }) };
          }
          return { eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) };
        },
      };
    },
  };
  let refusal: unknown = null;
  try { await readMerchant(client, "INVENTED MERCHANT"); }
  catch (error) { refusal = error; }
  expect(refusal instanceof Error && /limit|1000|truncat/i.test(refusal.message)).toBe(true);
});
