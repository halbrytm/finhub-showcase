/** #156 AC2: independently specified fetch windows through the shared run,
 * with an injected clock and invented ports. Also serves isolated mutations. */
import { vi, expect, it } from "vitest";
import { runSync, type ConnectionToSync, type SyncRunPorts } from "../../supabase/functions/_shared/eb/syncRun.ts";
const NOW = new Date("2026-10-25T12:00:00Z");
const Iskra = "Iskra Bank";
function connection(bank: string, watermark: Date | null = null, resume: string | null = null): ConnectionToSync {
  return { id: "invented-c156", institutionName: bank, lastSuccessfulSyncAt: watermark, consentValidUntil: new Date("2099-01-01"),
    accounts: [{ id: "invented-a156", ebAccountUid: "invented-u156", product: null, resumeDateFrom: resume, resumeContinuationKey: resume ? "stored-key" : null }] };
}
function world(c: ConnectionToSync) {
  const requests: { dateFrom: string; continuationKey: string | null }[] = [];
  const ports: SyncRunPorts = {
    markConnectionRejected: vi.fn(async () => {}),
    now: () => NOW, elapsedMs: () => 0, listActiveConnections: async () => [c], markConnectionExpired: async () => {},
    claimConnectionAccess: async () => ({ allowed: true }), fetchBalances: async () => ({ ok: true, body: { balances: [] }, httpStatus: 200 }),
    storeAccountBalances: async () => {}, fetchPage: async p => { requests.push(p); return { ok: true, body: { transactions: [] }, httpStatus: 200 }; },
    storeRawPayload: async () => ({ ok: true }), updateAccountResumeState: async () => {}, recordConnectionFailure: async () => {},
    createRun: async () => "invented-run156", finishRun: async () => {}, holdsEnabled: false, readHoldPools: async () => ({ holds: [], booked: [] }),
    pairHold: async () => {}, readPendingHolds: async () => [], expireHolds: async () => {},
  };
  return { ports, requests };
}
it("AC2: first Iskra run requests January; the next successful run overlaps by seven days", async () => {
  const c = connection(Iskra), w = world(c);
  const out = await runSync(w.ports);
  expect(out.successfulConnectionIds).toEqual([c.id]);
  expect(w.requests).toEqual([expect.objectContaining({ dateFrom: "2026-01-01", continuationKey: null })]);
  c.lastSuccessfulSyncAt = NOW;
  w.requests.length = 0;
  await runSync(w.ports);
  expect(w.requests).toEqual([expect.objectContaining({ dateFrom: "2026-10-18", continuationKey: null })]);
});
it.each(["Lazur", "Orbita"])("AC2: first %s window is exactly 730 days, unchanged", async bank => {
  const w = world(connection(bank)); await runSync(w.ports);
  expect(w.requests[0]!.dateFrom).toBe("2024-10-25");
});
it.each([null, new Date("2026-10-20T00:00:00Z")])("AC2: Iskra resume replays February date and continuation with watermark %s", async watermark => {
  const w = world(connection(Iskra, watermark, "2026-02-17")); await runSync(w.ports);
  expect(w.requests).toEqual([expect.objectContaining({ dateFrom: "2026-02-17", continuationKey: "stored-key" })]);
});
