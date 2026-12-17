/** SE3 delivery: fake I/O ports, real encryption, no network or database. */
import { generateKeyPairSync } from "node:crypto";
import { expect, it } from "vitest";
import { deliveryConfigFrom } from "../../supabase/functions/_shared/notify/deliver.ts";
import { notifyAfterSyncFailure, type SyncFailurePorts } from "../../supabase/functions/_shared/notify/syncFailure.ts";
import { authSecret, decrypt, receiverPublic } from "../push-p1/decrypt.ts";

function fixture() {
  const at = new Date("2026-11-07T06:30:00Z");
  const claims = new Set<string>();
  const posted: unknown[] = [];
  const logs: string[] = [];
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const config = deliveryConfigFrom({
    vapidPrivateJwk: JSON.stringify(privateKey.export({ format: "jwk" })),
    vapidSubject: "mailto:invented@example.invalid", extraOrigins: undefined,
  });
  const ports: SyncFailurePorts = {
    now: () => at, log: (event, detail) => { logs.push(JSON.stringify({ event, ...detail })); },
    deliveryConfig: () => config, notificationsEnabled: async () => true,
    readMembers: async () => [{ userId: "invented-member", largeSpendSince: null, settings: {
      enabled: { broken: true, deadline: false, new_rows: false, large_spend: false, month_ready: false },
      newRowsMode: "per_sync", largeSpendThresholdMinor: 100000,
    } }],
    readConnections: async () => [{
      id: "c", institutionName: "Iskra Bank", status: "active", createdAt: "2026-01-01",
      consentValidUntil: "2035-01-01", lastSuccessfulSyncAt: null, lastError: null,
    }],
    readSyncRuns: async () => [{ id: "r", startedAt: at, status: "failed", connectionOutcomes: [] }],
    readConnectionAccounts: async () => [], readConnectionAccesses: async () => [],
    claimOccurrence: async (n) => {
      const key = `${n.userId}|${n.kind}|${n.occurrenceKey}`;
      if (claims.has(key)) return false;
      claims.add(key);
      return true;
    },
    listSubscriptions: async () => ["one", "two"].map((id) => ({
      id, endpoint: `https://web.push.apple.com/invented-${id}`, p256dh: receiverPublic, auth: authSecret,
    })),
    subscriptionExists: async () => true,
    post: async (request) => {
      posted.push(JSON.parse(decrypt(request.body).toString()));
      return 201;
    },
    deleteSubscription: async () => {}, stampSuccess: async () => {},
  };
  const input = { runId: "r", runAt: at };
  return { ports, input, claims, posted, logs };
}

it("same run processed twice concurrently: one claim, one copy on each device", async () => {
  const f = fixture();
  await Promise.all([notifyAfterSyncFailure(f.input, f.ports), notifyAfterSyncFailure(f.input, f.ports)]);
  expect([...f.claims]).toEqual(["invented-member|broken|r:c"]);
  expect(f.posted).toEqual([1, 2].map(() => ({
    title: "FinHub", body: "Iskra: brak nowych danych. Nieznany błąd. Zgłoś do sprawdzenia.",
    kind: "broken", path: "/wiecej/polaczenia",
  })));
  await notifyAfterSyncFailure(f.input, f.ports);
  expect(f.posted).toHaveLength(2);
});

it.each([503, 429, null, "throw"] as const)("push fails (%s): failure logged, no retries for this run", async (status) => {
  const f = fixture();
  let attempts = 0;
  f.ports.post = async () => {
    attempts++;
    if (status === "throw") throw new Error("invented private detail");
    return status;
  };
  const result = await notifyAfterSyncFailure(f.input, f.ports);
  expect(result).toMatchObject({ outcome: "delivered", tally: { sent: 0 } });
  expect(attempts).toBeGreaterThan(0);
  const firstAttempts = attempts;
  await notifyAfterSyncFailure(f.input, f.ports);
  expect(attempts).toBe(firstAttempts);
  const failureLogged = f.logs.map((line) => JSON.parse(line)).some((entry) =>
    entry.status === status || entry.temporary > 0 || entry.noAnswer > 0 || entry.errors > 0 || entry.failed > 0,
  );
  expect(failureLogged).toBe(true);
  expect(f.logs.join("\n")).not.toContain("invented private detail");
});

it("global off, or out of send time: nothing is claimed or posted", async () => {
  for (const mode of ["off", "time"]) {
    const f = fixture();
    if (mode === "off") f.ports.notificationsEnabled = async () => false;
    else f.ports.mayStartSend = () => false;
    await notifyAfterSyncFailure(f.input, f.ports);
    expect(f.claims.size).toBe(0);
    expect(f.posted).toEqual([]);
  }
});

it.each(["readMembers", "readConnections", "readSyncRuns", "readConnectionAccounts", "readConnectionAccesses"] as const)("a failing %s is isolated and logged; no claim", async (port) => {
  const f = fixture();
  f.ports[port] = async () => { throw new Error("invented private detail"); };
  await expect(notifyAfterSyncFailure(f.input, f.ports)).resolves.toMatchObject({ outcome: "failed", stage: "read" });
  expect(f.claims.size).toBe(0);
  expect(f.posted).toEqual([]);
  expect(f.logs.join("\n")).toContain("read failed");
  expect(f.logs.join("\n")).not.toContain("invented private detail");
});
