import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { warsawDate } from "../../supabase/functions/_shared/calendar.ts";
import { CASH_MESSAGES, parseCashEntry } from "../../supabase/functions/_shared/cash/entry.ts";

// The Vitest harness deliberately has no Next alias resolver. Compile the server module into an
// isolated CommonJS context and supply only its imported seams; no database or Next server is run.
// Expectations below come from AC30, not from this source file.
const createClient = vi.fn();
const source = readFileSync(process.env.FINHUB_CASH_MUTANT ?? new URL("../../src/lib/transakcje/cash.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const modules: Record<string, object> = {
  "@/lib/supabase/server": { createClient },
  "@shared/calendar.ts": { warsawDate },
  "@shared/cash/entry.ts": { CASH_MESSAGES, parseCashEntry },
  "@/components/category-drawer/colours": { toColorGroup: () => "neutral" },
  "./category-choices": { readCategoryChoices: vi.fn() },
  "./outcome": { CASH_GONE: "gone", SAVE_FAILED: "failed" },
};
const exports: Record<string, unknown> = {};
runInNewContext(compiled, { exports, require: (id: string) => {
  if (!(id in modules)) throw new Error(`Unexpected server import: ${id}`);
  return modules[id];
}, console });
const { performAddCash, performDeleteCash, performEditCash } = exports as {
  performAddCash: (input: unknown) => Promise<{ ok: boolean; fields: Record<string, string> }>;
  performDeleteCash: (input: unknown) => Promise<{ ok: boolean }>;
  performEditCash: (input: unknown) => Promise<{ ok: boolean; fields: Record<string, string> }>;
};

const categoryId = "11111111-1111-4111-8111-111111111111";
const base = { amount: "48,00", direction: "DBIT", date: "2026-09-30", categoryId, note: "Invented bypass" };

describe("AC30 server validation when the sheet is bypassed", () => {
  beforeEach(() => createClient.mockReset());

  it.each([
    [{ amount: "" }, "amount"], [{ amount: "0" }, "amount"],
    [{ amount: "48,001" }, "amount"], [{ amount: "-48" }, "amount"],
    [{ amount: "forty eight" }, "amount"], [{ categoryId: "" }, "category"],
    [{ date: "2999-01-01" }, "date"], [{ note: "x".repeat(81) }, "note"],
  ] as const)("rejects tampered add %j before reaching the database", async (patch, field) => {
    const result = await performAddCash({ ...base, ...patch });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.fields[field]).toBeTruthy();
    expect(createClient).not.toHaveBeenCalled();
  });

  it("rejects a tampered edit before reaching the database", async () => {
    const result = await performEditCash({ ...base, id: crypto.randomUUID(), amount: "0" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.fields.amount).toBeTruthy();
    expect(createClient).not.toHaveBeenCalled();
  });

  it("a missing deletion id cannot reach the database", async () => {
    expect((await performDeleteCash({ id: "not-an-id" })).ok).toBe(false);
    expect(createClient).not.toHaveBeenCalled();
  });

  it("cash edit and delete actions cannot change a bank row even when given its id", async () => {
    const bank = { id: crypto.randomUUID(), origin: "bank", amount_minor: 900, category_id: categoryId };
    createClient.mockResolvedValue({
      from(table: string) {
        let method = "select";
        const conditions: Record<string, string> = {};
        let nextAmount = bank.amount_minor;
        const matches = () => table === "categories" ||
          Object.entries(conditions).every(([key, value]) => String(bank[key as keyof typeof bank]) === value);
        const query = {
          select() { return this; },
          eq(key: string, value: string) { conditions[key] = value; return this; },
          update(fields: { amount_minor: number }) { method = "update"; nextAmount = fields.amount_minor; return this; },
          delete() { method = "delete"; return this; },
          async maybeSingle() {
            return { data: matches() ? (table === "categories"
              ? { id: categoryId, name: "Invented category", active: true, color_group: "neutral" }
              : { id: bank.id, category_id: bank.category_id }) : null, error: null };
          },
          then(resolve: (value: { data: { id: string }[]; error: null }) => unknown) {
            const found = matches();
            if (found && method === "update") bank.amount_minor = nextAmount;
            if (found && method === "delete") bank.origin = "deleted";
            return Promise.resolve({ data: found ? [{ id: bank.id }] : [], error: null }).then(resolve);
          },
        };
        return query;
      },
    });
    const edit = await performEditCash({ ...base, id: bank.id, amount: "17,00" });
    expect(edit.ok).toBe(false);
    const deletion = await performDeleteCash({ id: bank.id });
    expect(deletion.ok).toBe(false);
    expect(bank).toMatchObject({ origin: "bank", amount_minor: 900 });
  });
});
