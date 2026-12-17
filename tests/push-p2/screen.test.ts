/**
 * #148 P2 — the pure part of Więcej → Powiadomienia, from the spec's own words
 * (.ai/specs/2026-10-24-push-notifications.md §4.1, AC1, AC4, AC5b, AC5c, AC8; frames N1a–N1c) and the
 * approved usage events (.ai/design/usage-events.md „Added 2026-10-24” → #146). The oracle below is
 * written from §4.1's five cases, not from `deviceBlock`'s code. Invented values only; no I/O.
 */
import { describe, expect, it } from "vitest";
import {
  DENIED_TEXT, DISABLE_TEXT, ELSEWHERE_TEXT, ENABLE_TEXT, ON_HERE_TEXT, applicationServerKey, deviceBlock, isThresholdMinor,
  parseSubscription, parseThresholdZloty, type DeviceFacts, type PermissionState,
} from "../../supabase/functions/_shared/notify/screen.ts";
import { readNotificationMarker } from "../../supabase/functions/_shared/notify/marker.ts";
import { buildNotificationPayload, PayloadError } from "../../supabase/functions/_shared/notify/payload.ts";
import { thresholdBucket } from "../../supabase/functions/_shared/usage/buckets.ts";

// ---- §4.1's device block -------------------------------------------------------------------------

/** §4.1, case by case. `null` for the brief's „no VAPID key” state (the button shows, disabled). */
function expected(f: DeviceFacts): string {
  // „Anything else (Safari tab, laptop, another browser)”: not the home-screen app, or no push support.
  if (!f.standalone || !f.supported) return "elsewhere";
  // „Permission denied in iOS: how to turn it on in iOS Settings; no button.”
  if (f.permission === "denied") return "denied";
  // „Permission granted and subscribed”.
  if (f.permission === "granted" && f.subscribed) return "on";
  // The two button states need a key to subscribe with; without one: „not available”.
  if (!f.keyAvailable) return "unavailable";
  // „Permission granted, not subscribed: Włącz powiadomienia again” / „permission not asked yet: Włącz powiadomienia”.
  return f.permission === "granted" ? "enable" : "ask";
}

const PERMISSIONS: PermissionState[] = ["default", "granted", "denied"];
const BOOLS = [false, true];
const ALL: DeviceFacts[] = BOOLS.flatMap((standalone) => BOOLS.flatMap((supported) => PERMISSIONS.flatMap((permission) =>
  BOOLS.flatMap((subscribed) => BOOLS.map((keyAvailable) => ({ standalone, supported, permission, subscribed, keyAvailable }))))));

describe("§4.1 the device block", () => {
  const app = { standalone: true, supported: true, keyAvailable: true };
  it("AC1: the home-screen app with permission not yet asked shows the button state (ask)", () => {
    expect(deviceBlock({ ...app, permission: "default", subscribed: false })).toBe("ask");
  });
  it("AC5b: permission granted and no subscription on this device shows the button again (enable), not ask", () => {
    expect(deviceBlock({ ...app, permission: "granted", subscribed: false })).toBe("enable");
  });
  it("N1b: permission granted and subscribed is on", () => {
    expect(deviceBlock({ ...app, permission: "granted", subscribed: true })).toBe("on");
  });
  it("AC5c: permission denied is the iOS Settings hint — also when a stale subscription is reported, and without a key", () => {
    for (const subscribed of BOOLS) for (const keyAvailable of BOOLS)
      expect(deviceBlock({ ...app, permission: "denied", subscribed, keyAvailable })).toBe("denied");
  });
  it("AC4: anywhere other than the home-screen app is elsewhere, whatever the permission, subscription or key", () => {
    for (const f of ALL.filter((f) => !f.standalone || !f.supported)) expect(deviceBlock(f), JSON.stringify(f)).toBe("elsewhere");
  });
  it("no VAPID key: the two button states become unavailable; on and denied are unaffected", () => {
    expect(deviceBlock({ ...app, keyAvailable: false, permission: "default", subscribed: false })).toBe("unavailable");
    expect(deviceBlock({ ...app, keyAvailable: false, permission: "granted", subscribed: false })).toBe("unavailable");
    expect(deviceBlock({ ...app, keyAvailable: false, permission: "granted", subscribed: true })).toBe("on");
  });
  it("every one of the 48 combinations matches §4.1 case by case", () => {
    expect(ALL).toHaveLength(48);
    for (const f of ALL) expect(deviceBlock(f), JSON.stringify(f)).toBe(expected(f));
  });
  it("the words are §4.1's and the frames': the button, the on line, the off link, where notifications work, iOS Settings", () => {
    expect(ENABLE_TEXT).toBe("Włącz powiadomienia");
    expect(ON_HERE_TEXT).toBe("Powiadomienia włączone na tym telefonie");
    expect(DISABLE_TEXT).toBe("Wyłącz na tym telefonie");
    expect(ELSEWHERE_TEXT).toContain("Powiadomienia działają w aplikacji FinHub dodanej do ekranu głównego iPhone'a");
    expect(DENIED_TEXT).toMatch(/Ustawieniach iPhone'a/);
  });
});

// ---- AC3: what a subscription may be -------------------------------------------------------------

const P256DH = `B${"A".repeat(86)}`; // 87 base64url characters, invented
const AUTH = "invented-auth-secret12"; // 22 base64url characters, invented
const sub = (endpoint: unknown, ...rest: [keys?: unknown]) => ({ endpoint, keys: rest.length === 0 ? { p256dh: P256DH, auth: AUTH } : rest[0] });

describe("AC3 the subscription a Server Action accepts: https Apple push endpoints only", () => {
  it("accepts an https endpoint on an Apple push host, with keys of the right shape", () => {
    expect(parseSubscription(sub("https://web.push.apple.com/QInvented-device-token"))).toEqual({
      endpoint: "https://web.push.apple.com/QInvented-device-token", p256dh: P256DH, auth: AUTH,
    });
    expect(parseSubscription(sub("https://api.push.apple.com/3/device/invented"))).not.toBeNull();
  });
  it("refuses every other endpoint: http, other push services, lookalikes, ports, credentials, local listeners, whitespace", () => {
    for (const endpoint of [
      "http://web.push.apple.com/invented",
      "https://push.apple.com/invented", // the bare domain, not a host under it
      "https://fcm.googleapis.com/fcm/send/invented",
      "https://updates.push.services.mozilla.com/wpush/v2/invented",
      "https://wns2-par02p.notify.windows.com/w/?token=invented",
      "https://web.push.apple.com.evil.example/invented",
      "https://evilpush.apple.com.example/invented",
      "https://evil.example/web.push.apple.com/invented",
      "https://evil.example/?h=.push.apple.com",
      "https://web.push.apple.com:8443/invented",
      "https://user:pass@web.push.apple.com/invented",
      "https://user@web.push.apple.com/invented",
      "http://127.0.0.1:54999/invented",
      "http://localhost/invented",
      "https://web.push.apple.com/in vented",
      "https://web.push.apple.com/in\tvented",
      " https://web.push.apple.com/invented",
      "javascript:alert(1)",
      "//web.push.apple.com/invented",
      "",
      42,
      null,
      undefined,
      { toString: () => "https://web.push.apple.com/x" },
    ]) expect(parseSubscription(sub(endpoint)), String(endpoint)).toBeNull();
  });
  it("refuses missing or malformed keys and non-objects", () => {
    const ok = "https://web.push.apple.com/invented";
    for (const keys of [undefined, null, {}, { p256dh: P256DH }, { auth: AUTH }, { p256dh: P256DH.slice(1), auth: AUTH },
      { p256dh: P256DH, auth: AUTH.slice(1) }, { p256dh: `${P256DH}+`, auth: AUTH }, { p256dh: P256DH, auth: `${AUTH.slice(0, 21)}/` },
      { p256dh: 1, auth: AUTH }, "keys"]) expect(parseSubscription(sub(ok, keys)), JSON.stringify(keys)).toBeNull();
    for (const input of [null, undefined, "https://web.push.apple.com/invented", 1, []]) expect(parseSubscription(input)).toBeNull();
  });
});

// ---- §4.1 the threshold: whole złoty, > 0 --------------------------------------------------------

describe("§4.1 / brief: the threshold field takes whole złoty above zero, stored in grosze", () => {
  it("whole złoty become grosze, with or without a thousands space (ordinary or no-break)", () => {
    expect(parseThresholdZloty("1000")).toBe(100_000);
    expect(parseThresholdZloty("1 000")).toBe(100_000);
    expect(parseThresholdZloty("1 000")).toBe(100_000);
    expect(parseThresholdZloty(" 250 ")).toBe(25_000);
    expect(parseThresholdZloty("1")).toBe(100);
  });
  it("refuses zero, signs, decimals, exponents, hex, letters, empty, full-width digits and numbers too large to store", () => {
    for (const text of ["0", "00", "0 000", "-5", "+5", "1000,50", "1000.5", "1,000", "1.000", "1e3", "0x10", "abc", "", "   ",
      "１０００", "99999999999999999999", "Infinity", "NaN", "5 zł"]) expect(parseThresholdZloty(text), text).toBeNull();
  });
  it("a Server Action stores only a safe positive whole-złoty count of grosze", () => {
    for (const ok of [100, 100_000, 250_000]) expect(isThresholdMinor(ok), String(ok)).toBe(true);
    for (const bad of [0, -100, 150, 99_999, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53, "100000", null, undefined])
      expect(isThresholdMinor(bad), String(bad)).toBe(false);
  });
});

// ---- the usage event's threshold bucket -----------------------------------------------------------

describe("usage events „Added 2026-10-24” #146: the threshold as <500, 500-999, 1000-1999, 2000+ (złoty)", () => {
  it("buckets by whole złoty at the four boundaries, compared in grosze", () => {
    const cases: [number, string | null][] = [
      [100, "<500"], [49_999, "<500"], [50_000, "500-999"], [99_999, "500-999"], [100_000, "1000-1999"],
      [199_999, "1000-1999"], [200_000, "2000+"], [10_000_000_000, "2000+"], [0, null], [-100, null],
    ];
    for (const [minor, bucket] of cases) expect(thresholdBucket(minor), String(minor)).toBe(bucket);
  });
});

// ---- AC19 the tap marker and the payload's kind ------------------------------------------------------

describe("AC19 / usage: the tap marker carries notification_kind only for one of the five kinds", () => {
  it("bare marker is a tap without a kind; a known kind is read; anything else is a tap without a kind or no tap", () => {
    expect(readNotificationMarker("#powiadomienie")).toEqual({ kind: null });
    for (const kind of ["new_rows", "broken", "deadline", "large_spend", "month_ready"])
      expect(readNotificationMarker(`#powiadomienie=${kind}`)).toEqual({ kind });
    for (const hash of ["#powiadomienie=", "#powiadomienie=evil", "#powiadomienie=__proto__", "#powiadomienie=new_rows&x=1",
      "#powiadomienie=LARGE_SPEND", "#powiadomienie=large_spend "]) expect(readNotificationMarker(hash), hash).toEqual({ kind: null });
    for (const hash of ["", "#", "#powiadomienia", "#x#powiadomienie", "powiadomienie", "#Powiadomienie"])
      expect(readNotificationMarker(hash), hash).toBeNull();
  });
  it("the payload names its kind when given, stays P1's three keys without one, and refuses an unknown kind", () => {
    const decode = (bytes: Uint8Array) => JSON.parse(new TextDecoder().decode(bytes));
    expect(decode(buildNotificationPayload("Duży wydatek: −1 500,00 zł · Invented", "/transakcje/x", "large_spend")))
      .toEqual({ title: "FinHub", body: "Duży wydatek: −1 500,00 zł · Invented", path: "/transakcje/x", kind: "large_spend" });
    expect(Object.keys(decode(buildNotificationPayload("Invented", "/")))).toEqual(["title", "body", "path"]);
    expect(() => buildNotificationPayload("Invented", "/", "evil" as never)).toThrow(PayloadError);
  });
});

describe("the VAPID public key: missing, blank or malformed gives no key (the „not available” state)", () => {
  it("a 65-octet uncompressed P-256 point is the key; anything else is null", () => {
    const point = new Uint8Array(65); point[0] = 0x04; point.fill(7, 1);
    const b64 = Buffer.from(point).toString("base64url");
    expect(applicationServerKey(b64)).toEqual(point);
    expect(applicationServerKey(` ${b64} `)).toEqual(point);
    const compressed = new Uint8Array(65); compressed[0] = 0x02;
    for (const text of [undefined, null, "", "   ", "not-a-key!", Buffer.from(point.slice(0, 64)).toString("base64url"),
      Buffer.from(compressed).toString("base64url")]) expect(applicationServerKey(text as string), String(text)).toBeNull();
  });
});
