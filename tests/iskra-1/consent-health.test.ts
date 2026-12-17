/** #156 AC7: job 3's thresholds, dismissals, renewal and push (c), no special
 * Iskra branch. Shell is used only to split the displayed command: node is a
 * function returning argv, never the real executable or a bank request. */
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { evaluateHealth, type ConnectionRecord } from "../../supabase/functions/_shared/health/freshness.ts";
import { connectionBadge, consentBanners, renewalCommand, showsRenewalBox } from "../../supabase/functions/_shared/health/labels.ts";
import { decideDeadline } from "../../supabase/functions/_shared/notify/decide.ts";
import { determineAccountKind } from "../../supabase/functions/_shared/eb/balances.ts";
import type { Member } from "../../supabase/functions/_shared/notify/settings.ts";

const Iskra = "Iskra Bank";
const NOW = new Date("2026-10-25T12:00:00+01:00");
const member = (id: string, on = true): Member => ({ userId: id, largeSpendSince: null, settings: {
  enabled: { new_rows: true, broken: true, deadline: on, large_spend: true, month_ready: true }, newRowsMode: "daily", largeSpendThresholdMinor: 100000,
} });
function connection(days: number, status: ConnectionRecord["status"] = "active"): ConnectionRecord {
  return { id: "invented-iskra-health-156", institutionName: Iskra, createdAt: "2026-10-01T00:00:00Z", status,
    consentValidUntil: new Date(NOW.getTime() + days * 86400000).toISOString(), lastSuccessfulSyncAt: NOW.toISOString(), lastError: null };
}

describe("Iskra-1 AC7 — normal consent behavior", () => {
  it.each([
    [15, null, "aktywna"], [14, "14d", "wygasa za 14 dni"], [4, "14d", "wygasa za 4 dni"],
    [3, "3d", "wygasa za 3 dni"], [0, "3d", "wygasa dziś"], [-1, "expired", "wygasła"],
  ] as const)("N=%s → %s, badge, banner, renewal and push to both members", (days, level, badge) => {
    const c = connection(days), health = evaluateHealth({ connections: [c], runs: [], now: NOW });
    const bank = health.banks[0]!;
    expect(bank.consentLevel).toBe(level); expect(connectionBadge(bank)).toBe(badge);
    expect(showsRenewalBox(bank)).toBe(level !== null);
    const banners = consentBanners(health, []);
    expect(banners).toHaveLength(level === null ? 0 : 1);
    const ns = decideDeadline({ now: NOW, connections: [c], members: [member("owner"), member("ewa"), member("disabled", false)] });
    expect(ns).toHaveLength(level === null ? 0 : 2);
    if (level !== null) {
      expect(banners[0]).toMatchObject({ connectionId: c.id, level });
      expect(ns.map(n => n.userId).sort()).toEqual(["ewa", "owner"]);
      for (const n of ns) expect(n).toMatchObject({ kind: "deadline", occurrenceKey: `${c.id}:${level}`, payload: { path: "/wiecej/polaczenia" } });
    }
  });

  it.each(["expired", "rejected"] as const)("%s overrides a future consent", status => {
    const c = connection(90, status), health = evaluateHealth({ connections: [c], runs: [], now: NOW });
    expect(health.banks[0]!.consentLevel).toBe("expired");
    expect(decideDeadline({ now: NOW, connections: [c], members: [member("owner")] })[0]!.occurrenceKey).toBe(`${c.id}:expired`);
  });

  it("a dismissed Iskra 14d banner stays hidden until it worsens to 3d", () => {
    const dismissed = [{ bannerKey: "consent:invented-iskra-health-156", level: "14d" as const }];
    expect(consentBanners(evaluateHealth({ connections: [connection(14)], runs: [], now: NOW }), dismissed)).toEqual([]);
    expect(consentBanners(evaluateHealth({ connections: [connection(3)], runs: [], now: NOW }), dismissed)).toEqual([expect.objectContaining({ level: "3d" })]);
  });

  it("the Połączenia renewal command passes Iskra's complete catalogue name as one --bank argument", () => {
    const command = renewalCommand(Iskra);
    const nodePart = command.slice(command.indexOf("node scripts/bootstrap-connection/index.ts"));
    const argv = execFileSync("/bin/zsh", ["-c", `node() { printf '%s\\n' "$@"; }; R=https://callback.invalid; ${nodePart}`], { encoding: "utf8" }).trim().split("\n");
    expect(argv).toEqual(["scripts/bootstrap-connection/index.ts", "--bank", Iskra, "--redirect-url", "https://callback.invalid"]);
  });
});

describe("Iskra-1 account-kind regression: both balances AND a card-naming product", () => {
  it.each([null, "Invented current account", "mastercard invented", "Karta invented", "visa invented"])("product %j across all balance shapes", product => {
    const namesCard = product !== null && product !== "Invented current account";
    for (const hasITBD of [false, true]) for (const hasITAV of [false, true]) {
      expect(determineAccountKind({ product, hasITBD, hasITAV })).toBe(hasITBD && hasITAV && namesCard ? "card" : "current");
    }
  });
});
