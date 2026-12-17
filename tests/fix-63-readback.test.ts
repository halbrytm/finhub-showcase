// Fix #63 (light tier, written by /cto from the brief's demands, `.ai/review/fix-63-pick-readback.md`):
// a pick or undo whose write succeeded is reported as saved even when reading the rows back fails.
import { afterEach, describe, expect, it, vi } from "vitest";

const ROW_TEXT = "INVENTED ROW TEXT THAT MUST NOT BE LOGGED";

// Every query builder call returns the same builder; awaiting it yields a read error.
function failingQuery(): unknown {
  const result = { data: null, error: { message: ROW_TEXT } };
  const builder: unknown = new Proxy(function () {}, {
    get(_target, prop) {
      if (prop === "then") return (resolve: (value: unknown) => void) => resolve(result);
      return () => builder;
    },
    apply() {
      return builder;
    },
  });
  return builder;
}

const PRIOR = {
  transactions: [{ transactionId: "00000000-0000-4000-8000-000000000001" }],
};

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: async () => ({ data: PRIOR, error: null }),
    from: () => failingQuery(),
  }),
}));

afterEach(() => vi.restoreAllMocks());

describe("fix #63 — a failed read-back after a successful write", () => {
  it("undo: reports ok with no patches, and logs only a fixed code", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { performUndo } = await import("@/lib/transakcje/pick");

    const outcome = await performUndo(PRIOR);

    expect(outcome).toEqual({ ok: true, patches: null });
    expect(log).toHaveBeenCalledWith("undo read-back failed", "READBACK");
    expect(JSON.stringify(log.mock.calls)).not.toContain(ROW_TEXT);
  });
});
