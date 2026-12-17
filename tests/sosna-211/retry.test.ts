import { beforeEach, describe, expect, it, vi } from "vitest";

// #211 (Devid's A6-1, A6-3), light tier: /cto's tests from the queue brief's criteria T1, T2 and T4. The upload is
// driven through `performSosnaUpload` with a recording stand-in for the member's Supabase client. Invented values.

const ACCOUNT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CATEGORY = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const h = vi.hoisted(() => ({
  filters: [] as string[][],
  rpcs: [] as { fn: string; args: unknown }[],
  failRead: false,
  rowsAdded: 0,
}));

function query(table: string) {
  const filters: string[] = [table];
  const chain: Record<string, unknown> = {};
  for (const name of ["select", "eq", "is", "not", "in", "order", "range", "returns"]) {
    chain[name] = (...args: unknown[]) => { filters.push(`${name}:${args.map(String).join(",")}`); return chain; };
  }
  chain.then = (resolve: (v: unknown) => void) => {
    h.filters.push(filters);
    if (table === "transactions") {
      resolve(h.failRead ? { data: null, error: { message: "x" } } : {
        data: [{ id: "t1", merchant_key: "sklep", merchant_source: "counterparty", description_raw: null }], error: null,
      });
    } else if (table === "merchant_categories") {
      resolve({ data: [{ merchant_key: "sklep", title_key: null, category_id: CATEGORY }], error: null });
    } else resolve({ data: [], error: null });
  };
  return chain;
}

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: query,
    rpc: async (fn: string, args: unknown) => {
      h.rpcs.push({ fn, args });
      if (fn === "upload_sosna_file") {
        return { data: [{ account_id: ACCOUNT, upload_id: "u1", rows_added: h.rowsAdded, rows_present: 3 }], error: null };
      }
      return { data: 1, error: null };
    },
  }),
}));
vi.mock("@shared/pairs/run.ts", () => ({ runOwnTransferPairing: async () => {} }));
vi.mock("@/lib/sosna/accounts", async (original) => ({ ...(await original<object>()), loadUploadedAccounts: async () => [] }));
vi.mock("@shared/sosna/parse.ts", () => ({
  parseSosnaExport: () => ({ ok: true, ownNumber: "PL" + "2".repeat(26), rows: [], balance: { minor: 100, asOf: "2026-10-01" },
    newestBookingDate: "2026-10-01", oldestResolvedDate: "2026-09-01" }),
}));

const { performSosnaUpload } = await import("../../src/lib/sosna/upload.ts");
const { summariseUploads } = await import("../../src/lib/sosna/accounts.ts");

beforeEach(() => { h.filters = []; h.rpcs = []; h.failRead = false; vi.spyOn(console, "error").mockImplementation(() => {}); });

describe("T1: an upload categorises the account's untouched rows, even when it adds none", () => {
  it.each([0, 2])("rows added = %i: reads that account's uncategorised upload rows and categorises them from memory", async (added) => {
    h.rowsAdded = added;
    const outcome = await performSosnaUpload(new Uint8Array([1]), "plik.xml");
    expect(outcome.kind).toBe("added");
    const read = h.filters.find((f) => f[0] === "transactions")!;
    expect(read).toContain(`eq:account_id,${ACCOUNT}`);
    expect(read).toContain("eq:origin,upload");
    expect(read).toContain("is:category_id,null");
    expect(read.some((f) => f.startsWith("eq:upload_id"))).toBe(false);
    expect(h.rpcs).toContainEqual({ fn: "categorise_uploaded_rows", args: { p_category_id: CATEGORY, p_transaction_ids: ["t1"] } });
  });
});

describe("T2: a failed categorisation does not fail the upload", () => {
  it("the upload still answers added", async () => {
    h.rowsAdded = 0;
    h.failRead = true;
    expect((await performSosnaUpload(new Uint8Array([1]), "plik.xml")).kind).toBe("added");
    expect(h.rpcs.some((r) => r.fn === "categorise_uploaded_rows")).toBe(false);
  });
});

describe("T4: ties between uploads are broken at microsecond precision", () => {
  it("the later of two uploads within one millisecond is the last one", () => {
    const base = { account_id: ACCOUNT, uploaded_by: "m", newest_booking_date: "2026-10-01", balance_as_of: "2026-10-01" };
    const view = summariseUploads(ACCOUNT, "Sosna", [
      { ...base, uploaded_at: "2026-10-30T10:00:00.000200+00:00", balance_minor: 200 },
      { ...base, uploaded_at: "2026-10-30T10:00:00.000100+00:00", balance_minor: 100 },
    ]);
    expect(view!.lastUploadedAt).toBe("2026-10-30T10:00:00.000200+00:00");
    expect(view!.balanceMinor).toBe(200);
    const reversed = summariseUploads(ACCOUNT, "Sosna", [
      { ...base, uploaded_at: "2026-10-30T10:00:00.000100+00:00", balance_minor: 100 },
      { ...base, uploaded_at: "2026-10-30T10:00:00.000200+00:00", balance_minor: 200 },
    ]);
    expect(reversed!.balanceMinor).toBe(200);
  });
});
