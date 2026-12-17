/** AC9: isolate notify (f)'s gap decision from unrelated bank-freshness checklist items. */
import { generateKeyPairSync } from "node:crypto";
import { expect, it } from "vitest";
import { accountCoverage } from "../../supabase/functions/_shared/pairs/gaps.ts";
import { runScheduledChecks, type GapInputs, type ScheduledCheckPorts } from "../../supabase/functions/_shared/notify/checks.ts";
import { deliveryConfigFrom } from "../../supabase/functions/_shared/notify/deliver.ts";
import type { Notification } from "../../supabase/functions/_shared/notify/decide.ts";

const now = new Date("2026-11-05T19:10:00Z");
const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const config = deliveryConfigFrom({ vapidPrivateJwk: JSON.stringify(privateKey.export({ format: "jwk" })), vapidSubject: "mailto:invented@example.invalid", extraOrigins: undefined });
const A = "PL" + "1".repeat(26), B = "PL" + "2".repeat(26);
function ports(inputs: GapInputs, claimed: Pick<Notification, "userId" | "kind" | "occurrenceKey">[]): ScheduledCheckPorts {
  return {
    now: () => now, log: () => {}, notificationsEnabled: async () => true, deliveryConfig: () => config,
    readMembers: async () => [{ userId: "invented-member", largeSpendSince: null, settings: {
      enabled: { new_rows: false, broken: false, deadline: false, large_spend: false, month_ready: true },
      newRowsMode: "per_sync", largeSpendThresholdMinor: 100000,
    } }],
    readConnections: async () => [{ id: "c", institutionName: "Lazur", status: "active", createdAt: "2026-01-01T00:00:00Z", consentValidUntil: "2030-01-01T00:00:00Z", lastSuccessfulSyncAt: now.toISOString(), lastError: null }], readSyncReadingRows: async () => ({ runs: [], accounts: [], accesses: [] }),
    readNewestRun: async () => [], readNewestBackup: async () => [],
    // #181 re-expression: the evening check's new port; no evening run, as the fixture never had one.
    readLatestEveningRun: async () => null,
    readBankRowsInsertedSince: async () => [], readTakeOvers: async () => [],
    readMonthRows: async () => [{ id: "row", categoryId: "counted", categoryIsOwnTransfer: false, categoryOutsideTotals: false, excludedFromTotals: false, paired: false, pending: false }],
    readManualItems: async () => [], readUploadedAccounts: async () => [], isMonthClosed: async () => false,
    readGapInputs: async () => inputs,
    claimOccurrence: async n => { claimed.push(n); return true; }, listSubscriptions: async () => [],
    subscriptionExists: async () => false, post: async () => { throw new Error("No network allowed"); },
    deleteSubscription: async () => {}, stampSuccess: async () => {},
  };
}
for (const uploaded of [false, true]) {
  it.each([
    ["both inclusive edges", "2026-10-16", "2026-10-24", false],
    ["lower edge one day late", "2026-10-17", "2026-10-24", true],
    ["upper edge one day short", "2026-10-16", "2026-10-23", true],
  ])(`Iskra-4 AC9 notify (f) ${uploaded ? "uploaded" : "synced"}: %s`, async (_name, from, to, ready) => {
    const claimed: Pick<Notification, "userId" | "kind" | "occurrenceKey">[] = [];
    const inputs: GapInputs = {
      windowDays: 4, pairedIds: new Set(), brokenIds: new Set(), outsideTotalsCategoryIds: new Set(),
      accounts: [{ id: "a", ownNumber: A, coverage: null }, { id: "b", ownNumber: B,
        coverage: accountCoverage({ uploaded, oldestDay: from as string, newestBookedDay: to as string, lastSuccessfulSyncAt: `${to}T12:00:00Z` }) }],
      rows: [{ id: "row", account_id: "a", status: "BOOK", direction: "DBIT", amount_minor: 12345, currency: "PLN", transaction_date_resolved: "2026-10-20", category_id: "counted", counterparty_number: B, transaction_split_parts: [] }],
    };
    expect(await runScheduledChecks({ evening: true }, ports(inputs, claimed))).toMatchObject({ outcome: "delivered", tally: { errors: 0 } });
    expect(claimed.map(n => [n.kind, n.occurrenceKey])).toEqual(ready ? [["month_ready", "2026-10"]] : []);
  });
}
