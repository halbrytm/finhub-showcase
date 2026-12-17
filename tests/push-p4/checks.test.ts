/**
 * #150 P4 verifier: the scheduled check's order of reads, claims and sends, through fake ports — no
 * network, no database (the end-to-end version is function.test.ts). Spec AC5a, AC6, AC18, AC20,
 * AC21, §6 ("once" lives in the database), §8 (not retried). Invented values only.
 */
import { generateKeyPairSync } from "node:crypto";

import { describe, expect, it } from "vitest";

import { parseCheckRequestBody, runScheduledChecks, type ScheduledCheckPorts } from "../../supabase/functions/_shared/notify/checks.ts";
import { deliver, deliveryConfigFrom, SEND_TTL_SECONDS, type DeliveryConfig } from "../../supabase/functions/_shared/notify/deliver.ts";
import type { Notification } from "../../supabase/functions/_shared/notify/decide.ts";
import { memberFromEffectiveRow, type Member, type NotificationKind } from "../../supabase/functions/_shared/notify/settings.ts";
import { authSecret, receiverPublic } from "../push-p1/decrypt.ts";

const KINDS: NotificationKind[] = ["new_rows", "broken", "deadline", "large_spend", "month_ready"];
const A = "aaaaaaaa-0000-4000-8000-000000000001";

function jwk(): string {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const k = privateKey.export({ format: "jwk" });
  return JSON.stringify({ kty: k.kty, crv: k.crv, x: k.x, y: k.y, d: k.d });
}
const config = (): Promise<DeliveryConfig> =>
  deliveryConfigFrom({ vapidPrivateJwk: jwk(), vapidSubject: "mailto:test@example.invalid", extraOrigins: undefined });

const member = (mode: "per_sync" | "daily" = "daily", off: NotificationKind[] = []): Member => ({
  userId: A,
  largeSpendSince: null,
  settings: {
    enabled: Object.fromEntries(KINDS.map((k) => [k, !off.includes(k)])) as Record<NotificationKind, boolean>,
    newRowsMode: mode,
    largeSpendThresholdMinor: 100_000,
  },
});

const NOW = new Date("2026-11-05T19:10:00.000Z");

interface World {
  enabled: boolean;
  sent: Set<string>;
  subscriptions: { id: string; endpoint: string; p256dh: string; auth: string }[];
  statusFor: (endpoint: string) => number | null;
  events: string[];
  posts: { url: string; headers: Record<string, string> }[];
  deleted: string[];
  stamped: string[];
  members: Member[];
  /** Called before every send: lets a test change the world mid-run. */
  beforePost?: () => void;
  throwOn?: string;
}

function world(over: Partial<World> = {}): World {
  return {
    enabled: true,
    sent: new Set(),
    subscriptions: [{ id: "s1", endpoint: "https://web.push.apple.com/device-one", p256dh: receiverPublic, auth: authSecret }],
    statusFor: () => 201,
    events: [],
    posts: [],
    deleted: [],
    stamped: [],
    members: [member()],
    ...over,
  };
}

/** Ports over an in-memory world: a stale bank (b) and a dead schedule are always due. */
function portsOf(w: World, cfg: Promise<DeliveryConfig>): ScheduledCheckPorts {
  const read = <T>(name: string, value: T) => async () => {
    w.events.push(`read:${name}`);
    if (w.throwOn === name) throw new Error(`boom ${name}`);
    return value;
  };
  return {
    now: () => NOW,
    log: (event) => w.events.push(`log:${event}`),
    deliveryConfig: async () => {
      w.events.push("read:config");
      return cfg;
    },
    notificationsEnabled: async () => {
      w.events.push("switch");
      return w.enabled;
    },
    readMembers: async () => {
      w.events.push("read:members");
      if (w.throwOn === "members") throw new Error("boom");
      return w.members;
    },
    readConnections: read("connections", [
      {
        id: "c1", institutionName: "Lazur", createdAt: "2025-01-01T00:00:00.000Z", status: "active" as const,
        consentValidUntil: "2030-01-01T00:00:00.000Z", lastSuccessfulSyncAt: "2026-11-04T19:00:00.000Z", lastError: null,
      },
    ]),
    readSyncReadingRows: async () => ({ runs: [], accounts: [], accesses: [] }),
    readNewestRun: read("runs", [{ startedAt: "2026-11-04T19:00:00.000Z" }]),
    readNewestBackup: read("backups", []),
    // #181 re-expression: the port the evening check now reads (none → the 20:00 fallback, as before),
    // and a resolved date inside AC17a's bound (the day of NOW).
    readLatestEveningRun: read("eveningRun", null),
    readBankRowsInsertedSince: read("daily", [{ id: "r1", categoryId: null, insertedAt: "2026-11-05T10:00:00.000Z", transactionDateResolved: "2026-11-05" }]),
    readTakeOvers: read("takeovers", []),
    readMonthRows: read("monthRows", []),
    readManualItems: read("manual", []),
    readUploadedAccounts: read("uploads", []),
    readGapInputs: read("gaps", {
      windowDays: null, accounts: [], rows: [], pairedIds: new Set<string>(), brokenIds: new Set<string>(), outsideTotalsCategoryIds: new Set<string>(),
    }),
    isMonthClosed: read("closed", false),
    claimOccurrence: async (n) => {
      const key = `${n.userId}|${n.kind}|${n.occurrenceKey}`;
      w.events.push(`claim:${n.kind}`);
      if (w.throwOn === "claim") throw new Error("boom");
      if (w.sent.has(key)) return false;
      w.sent.add(key);
      return true;
    },
    listSubscriptions: async () => {
      w.events.push("list");
      return [...w.subscriptions];
    },
    subscriptionExists: async (id) => w.subscriptions.some((s) => s.id === id),
    post: async (request) => {
      w.beforePost?.();
      w.events.push("post");
      w.posts.push({ url: request.url, headers: request.headers });
      if (w.throwOn === "post") throw new Error("boom");
      return w.statusFor(request.url);
    },
    deleteSubscription: async (id) => {
      w.deleted.push(id);
      w.subscriptions = w.subscriptions.filter((s) => s.id !== id);
    },
    stampSuccess: async (id) => {
      w.stamped.push(id);
    },
  };
}

describe("AC21: the global switch", () => {
  it("off → nothing is read, claimed or sent", async () => {
    const w = world({ enabled: false });
    const out = await runScheduledChecks({ evening: true }, portsOf(w, config()));
    expect(out).toEqual({ outcome: "switched_off" });
    expect(w.events.filter((e) => e.startsWith("read:") || e.startsWith("claim") || e === "post" || e === "list")).toEqual([]);
  });

  it("turned off between the claim and the send → nothing is posted", async () => {
    const w = world();
    let calls = 0;
    const ports = portsOf(w, config());
    const original = ports.notificationsEnabled;
    ports.notificationsEnabled = async () => {
      calls += 1;
      // 1: the run's own check; 2: before the claim; 3: before the send → off.
      if (calls >= 3) w.enabled = false;
      return original();
    };
    await runScheduledChecks({ evening: false }, ports);
    expect(w.events).toContain("claim:broken");
    expect(w.posts).toEqual([]);
  });
});

describe("§6 / §8: claimed first, sent once, never retried", () => {
  it("every post comes after its own claim, and a second check of the same state sends nothing", async () => {
    const w = world();
    const cfg = config();
    const first = await runScheduledChecks({ evening: true }, portsOf(w, cfg));
    expect(first.outcome).toBe("delivered");
    const firstPosts = w.posts.length;
    expect(firstPosts).toBeGreaterThan(0);
    const claimIndex = w.events.indexOf(w.events.find((e) => e.startsWith("claim:"))!);
    expect(w.events.indexOf("post")).toBeGreaterThan(claimIndex);
    await runScheduledChecks({ evening: true }, portsOf(w, cfg));
    expect(w.posts.length).toBe(firstPosts);
  });

  it("two concurrent checks against one guard send each occurrence once", async () => {
    const w = world();
    const cfg = config();
    await Promise.all([runScheduledChecks({ evening: true }, portsOf(w, cfg)), runScheduledChecks({ evening: true }, portsOf(w, cfg))]);
    // broken ×2 (stale bank, dead schedule), new_rows daily, no (f) (bank data not 48 h after month-end? it is: synced 4.11) …
    const keys = [...w.sent];
    expect(w.posts.length).toBe(keys.length);
  });

  for (const status of [500, 429, 400, null] as (number | null)[]) {
    it(`a send answered ${status ?? "with no answer"} is not retried at the next check, and the subscription stays`, async () => {
      const w = world({ statusFor: () => status });
      const cfg = config();
      await runScheduledChecks({ evening: false }, portsOf(w, cfg));
      const posts = w.posts.length;
      expect(posts).toBeGreaterThan(0);
      await runScheduledChecks({ evening: false }, portsOf(w, cfg));
      expect(w.posts.length).toBe(posts);
      expect(w.deleted).toEqual([]);
      expect(w.subscriptions).toHaveLength(1);
    });
  }

  it("TTL is 24 h on every request", async () => {
    const w = world();
    await runScheduledChecks({ evening: false }, portsOf(w, config()));
    expect(SEND_TTL_SECONDS).toBe(24 * 60 * 60);
    for (const p of w.posts) expect(p.headers["TTL"] ?? p.headers["ttl"]).toBe(String(24 * 60 * 60));
  });
});

describe("AC6 / AC5a", () => {
  for (const status of [404, 410]) {
    it(`${status} → that subscription is deleted, the other device still gets it`, async () => {
      const w = world({
        subscriptions: [
          { id: "gone", endpoint: "https://web.push.apple.com/gone", p256dh: receiverPublic, auth: authSecret },
          { id: "ok", endpoint: "https://web.push.apple.com/ok", p256dh: receiverPublic, auth: authSecret },
        ],
        statusFor: (url) => (url.endsWith("/gone") ? status : 201),
      });
      await runScheduledChecks({ evening: false }, portsOf(w, config()));
      expect(w.deleted).toEqual(["gone"]);
      expect(w.stamped.every((id) => id === "ok")).toBe(true);
      // After its deletion the gone device is sent nothing more in the same run (AC5a).
      const goneCalls = w.posts.filter((p) => p.url.endsWith("/gone")).length;
      expect(goneCalls).toBe(1);
    });
  }

  it("a subscription deleted between the list and the send is not sent to", async () => {
    const w = world({
      subscriptions: [
        { id: "s1", endpoint: "https://web.push.apple.com/one", p256dh: receiverPublic, auth: authSecret },
        { id: "s2", endpoint: "https://web.push.apple.com/two", p256dh: receiverPublic, auth: authSecret },
      ],
    });
    w.beforePost = () => {
      w.subscriptions = w.subscriptions.filter((s) => s.id !== "s2");
    };
    await deliver(
      [{ userId: A, kind: "broken", occurrenceKey: "k", payload: { title: "FinHub", body: "x", path: "/", kind: "broken" } }],
      portsOf(w, config()),
      await config(),
    );
    expect(w.posts.map((p) => p.url)).toEqual(["https://web.push.apple.com/one"]);
  });

  it("an endpoint outside https *.push.apple.com is never posted to (no override configured)", async () => {
    const w = world({
      subscriptions: [
        { id: "evil", endpoint: "http://127.0.0.1:54391/x", p256dh: receiverPublic, auth: authSecret },
        { id: "evil2", endpoint: "https://push.apple.com.evil.example/x", p256dh: receiverPublic, auth: authSecret },
        { id: "evil3", endpoint: "https://fcm.googleapis.com/fcm/send/x", p256dh: receiverPublic, auth: authSecret },
      ],
    });
    await runScheduledChecks({ evening: false }, portsOf(w, config()));
    expect(w.posts).toEqual([]);
  });
});

describe("AC20's spirit: the check never throws and never breaks the schedule", () => {
  for (const where of ["members", "connections", "runs", "backups", "daily", "manual", "uploads", "gaps", "closed"]) {
    it(`a failing read (${where}) → a summary, nothing claimed, no throw`, async () => {
      const w = world({ throwOn: where });
      const out = await runScheduledChecks({ evening: true }, portsOf(w, config()));
      expect(out).toEqual({ outcome: "failed", stage: "read" });
      expect(w.events.some((e) => e.startsWith("claim:"))).toBe(false);
    });
  }

  for (const where of ["claim", "post"]) {
    it(`a failing ${where} → counted, the run goes on and answers`, async () => {
      const w = world({ throwOn: where });
      const out = await runScheduledChecks({ evening: false }, portsOf(w, config()));
      expect(out.outcome).toBe("delivered");
    });
  }

  it("the switch unreadable → failed, nothing read", async () => {
    const w = world();
    const ports = portsOf(w, config());
    ports.notificationsEnabled = async () => {
      throw new Error("down");
    };
    expect(await runScheduledChecks({ evening: true }, ports)).toEqual({ outcome: "failed", stage: "read" });
    expect(w.events.filter((e) => e.startsWith("read:"))).toEqual([]);
  });

  it("missing VAPID key → misconfigured: nothing read, claimed or sent (a claimed occurrence would be lost)", async () => {
    const w = world();
    const bad = deliveryConfigFrom({ vapidPrivateJwk: undefined, vapidSubject: "mailto:x@example.invalid", extraOrigins: undefined });
    bad.catch(() => {});
    const out = await runScheduledChecks({ evening: true }, portsOf(w, bad));
    expect(out).toEqual({ outcome: "misconfigured" });
    expect(w.events.some((e) => e.startsWith("claim:") || e === "post" || e === "read:members")).toBe(false);
  });

  it("logs never carry a secret: no endpoint, key or body in any logged detail", async () => {
    const logged: string[] = [];
    const w = world({ statusFor: () => 404 });
    const ports = portsOf(w, config());
    ports.log = (event, detail) => logged.push(JSON.stringify({ event, ...(detail ?? {}) }));
    await runScheduledChecks({ evening: true }, ports);
    const all = logged.join("\n");
    expect(all).not.toContain("device-one");
    expect(all).not.toContain(receiverPublic);
    expect(all).not.toContain(authSecret);
    expect(all).not.toContain(A);
    expect(all).not.toContain("nieaktualne");
  });
});

describe("§4.2 timing at the port level: (a) daily and (f) only at the evening check", () => {
  it("a daytime check never reads the digest or checklist inputs, and claims no new_rows/month_ready", async () => {
    const w = world();
    await runScheduledChecks({ evening: false }, portsOf(w, config()));
    for (const name of ["daily", "takeovers", "monthRows", "manual", "uploads", "gaps", "closed"]) {
      expect(w.events).not.toContain(`read:${name}`);
    }
    expect(w.events.filter((e) => e === "claim:new_rows" || e === "claim:month_ready")).toEqual([]);
  });

  it("the evening check claims the daily (a), and (f) when the previous month's checklist is all ✓", async () => {
    const w = world();
    await runScheduledChecks({ evening: true }, portsOf(w, config()));
    expect(w.events).toContain("claim:new_rows");
    expect(w.events).toContain("claim:month_ready");
  });

  // The month's listed rows feed the checklist's counts (uncategorised, pending holds): each alone blocks (f).
  const monthRow = (over: Record<string, unknown>) => ({
    id: "m1", categoryId: "cat", categoryIsOwnTransfer: false, categoryOutsideTotals: false, excludedFromTotals: false, paired: false, pending: false, ...over,
  });
  const blockers: [string, (p: ScheduledCheckPorts) => void][] = [
    ["an uncategorised row of the month", (p) => { p.readMonthRows = async () => [monthRow({ categoryId: null })]; }],
    ["a pending hold of the month", (p) => { p.readMonthRows = async () => [monthRow({ pending: true })]; }],
    ["a stale manual item", (p) => { p.readManualItems = async () => [{ name: "Gotówka", latestAsOf: "2026-10-30" }]; }],
    ["an uploaded account short of the month's end", (p) => { p.readUploadedAccounts = async () => [{ name: "Konto", dataThrough: "2026-10-30" }]; }],
    ["the month closed", (p) => { p.isMonthClosed = async () => true; }],
  ];
  for (const [what, change] of blockers) {
    it(`(f) is not claimed with ${what}`, async () => {
      const w = world();
      const ports = portsOf(w, config());
      change(ports);
      await runScheduledChecks({ evening: true }, ports);
      expect(w.events).not.toContain("claim:month_ready");
      expect(w.events).toContain("claim:new_rows");
    });
  }

  it("an excluded or paired uncategorised row does not block (f) (Miesiąc does not count it)", async () => {
    const w = world();
    const ports = portsOf(w, config());
    ports.readMonthRows = async () => [monthRow({ id: "x", categoryId: null, excludedFromTotals: true }), monthRow({ id: "y", categoryId: null, paired: true })];
    await runScheduledChecks({ evening: true }, ports);
    expect(w.events).toContain("claim:month_ready");
  });

  it("the request body: only a JSON boolean `evening` turns the evening on; anything odd is refused", () => {
    expect(parseCheckRequestBody('{"evening":true}')).toEqual({ ok: true, evening: true });
    expect(parseCheckRequestBody('{"evening":false}')).toEqual({ ok: true, evening: false });
    expect(parseCheckRequestBody("")).toEqual({ ok: true, evening: false });
    for (const bad of ['{"evening":"true"}', '{"evening":1}', "[true]", "true", "nope", "null"]) {
      expect(parseCheckRequestBody(bad)).toEqual({ ok: false });
    }
  });
});

describe("payloads carry `kind`", () => {
  it("every encrypted request was built from a payload with the notification's kind", async () => {
    // The decided notifications carry kind; deliver builds from them (decrypted end to end in function.test.ts).
    const n: Notification = { userId: A, kind: "deadline", occurrenceKey: "c:14d", payload: { title: "FinHub", body: "b", path: "/", kind: "deadline" } };
    const w = world();
    const t = await deliver([n], portsOf(w, config()), await config());
    expect(t.sent).toBe(1);
  });
});


it.each([undefined, null, "unreadable"])("AC17c: unreadable (e) moment %j leaves scheduled (b), (c), daily (a), (f) unaffected", async (since) => {
  const m = memberFromEffectiveRow({
    user_id: A, new_rows: true, broken: true, deadline: true, large_spend: true, month_ready: true,
    new_rows_mode: "daily", large_spend_threshold_minor: 100000, currency: "PLN", large_spend_since: since,
  });
  expect(m.largeSpendSince).toBeNull();
  const w = world({ members: [m] });
  const ports = portsOf(w, config());
  ports.readConnections = async () => [{
    id: "c1", institutionName: "Bank Wymyślony", createdAt: "2025-01-01T00:00:00Z", status: "active",
    consentValidUntil: "2026-11-10T19:10:00Z", lastSuccessfulSyncAt: NOW.toISOString(), lastError: null,
  }];
  expect((await runScheduledChecks({ evening: true }, ports)).outcome).toBe("delivered");
  expect([...new Set(w.events.filter((e) => e.startsWith("claim:")))].sort()).toEqual([
    "claim:broken", "claim:deadline", "claim:month_ready", "claim:new_rows",
  ]);
});
