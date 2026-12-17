/**
 * Więcej → Powiadomienia, the pure part (#148 P2; spec .ai/specs/2026-10-24-push-notifications.md
 * §4.1, AC1–AC5c, AC8; frames N1a `bFVty`, N1b `dWxOz`, N1c `jW351` in .ai/design/push/frames.html).
 *
 * What the screen decides without touching the browser or the database: which device block shows
 * for what the browser reports (§4.1's five cases), the Polish words of each block and of each
 * kind's row, the threshold field's parsing (whole złoty, > 0) and its display, the shape of a
 * subscription a Server Action accepts, and the VAPID public key as the `applicationServerKey`
 * bytes. The browser calls and the writes are `src/app/(app)/wiecej/powiadomienia/`.
 *
 * AC8's defaults are NOT here: the screen reads them from the database
 * (`public.my_notification_settings()`, migration 20261025150000), the one place they live.
 *
 * Dependency-free with no I/O (AGENTS.md, Conventions).
 */

import { isAllowedPushEndpoint } from "./hosts.ts";
import type { NewRowsMode, NotificationKind } from "./settings.ts";
import { base64UrlDecode } from "./webpush.ts";
import { THOUSANDS_SEPARATOR, formatMagnitude } from "../money.ts";

// ---------------------------------------------------------------------------
// The device block (§4.1)
// ---------------------------------------------------------------------------

/**
 * What the browser reports about this device.
 *
 * - `standalone`: FinHub runs as a home-screen app (`display-mode: standalone`, or iOS Safari's
 *   `navigator.standalone`).
 * - `supported`: the page has `Notification` and a service worker container.
 * - `permission`: `Notification.permission`.
 * - `subscribed`: this browser has a push subscription AND the signed-in member has a stored row for
 *   its endpoint. A browser subscription with no row of the member's (a subscription the sender
 *   deleted on a 404/410, §8) is "not subscribed": the tap stores it again.
 * - `keyAvailable`: the build carries a usable VAPID public key (`NEXT_PUBLIC_VAPID_PUBLIC_KEY`).
 */
/** `Notification.permission`'s three values (declared here: Deno has no DOM types). */
export type PermissionState = "default" | "granted" | "denied";

export interface DeviceFacts {
  standalone: boolean;
  supported: boolean;
  permission: PermissionState;
  subscribed: boolean;
  keyAvailable: boolean;
}

/**
 * The block on top of the screen:
 * - `ask` — N1a: home-screen app, permission not asked yet; „Włącz powiadomienia” (AC1).
 * - `enable` — N1a's button again: permission granted, this device not subscribed; the tap
 *   subscribes without a new prompt (AC5b).
 * - `on` — N1b: „Powiadomienia włączone na tym telefonie” with „Wyłącz na tym telefonie”.
 * - `denied` — N1c's denied variant: how to allow it in iOS Settings, no button (AC5c).
 * - `elsewhere` — N1c: a Safari tab, a laptop, another browser; no button (AC4).
 * - `unavailable` — the home-screen app could subscribe but the build has no VAPID public key: the
 *   button shows, disabled, with {@link UNAVAILABLE_TEXT} (brief: "the „not available” state").
 */
export type DeviceBlock = "ask" | "enable" | "on" | "denied" | "elsewhere" | "unavailable";

export function deviceBlock(facts: DeviceFacts): DeviceBlock {
  if (!facts.standalone || !facts.supported) return "elsewhere";
  if (facts.permission === "denied") return "denied";
  if (facts.permission === "granted" && facts.subscribed) return "on";
  if (!facts.keyAvailable) return "unavailable";
  return facts.permission === "granted" ? "enable" : "ask";
}

// Frame copy, verbatim from .ai/design/push/frames.html.

/** N1a `Gm79V`. */
export const OFF_HERE_TEXT = "Na tym telefonie powiadomienia są wyłączone.";
/** N1a `a8FR11`. */
export const ENABLE_TEXT = "Włącz powiadomienia";
/** N1a `yeGDW`. */
export const ENABLE_CAPTION = "iPhone zapyta o zgodę. Ustawienia poniżej możesz zmienić już teraz.";
/** N1b `N2Mp5N`. */
export const ON_HERE_TEXT = "Powiadomienia włączone na tym telefonie";
/** N1b `igWHv`. */
export const DISABLE_TEXT = "Wyłącz na tym telefonie";
/** N1c `K6IHX`. */
export const ELSEWHERE_TITLE = "Tu powiadomień nie będzie";
/** N1c `YOjcv`. */
export const ELSEWHERE_TEXT =
  "Powiadomienia działają w aplikacji FinHub dodanej do ekranu głównego iPhone'a. Otwórz ją tam i włącz powiadomienia.";
/** N1c `UU1pt`, the „zgoda odrzucona” variant's sentence (the frame quotes it). */
export const DENIED_TEXT = "Włącz je w Ustawieniach iPhone'a → FinHub → Powiadomienia.";
/** The section title above the kinds (`mPbdN`). */
export const KINDS_SECTION_TITLE = "CO WYSYŁAMY — TYLKO TOBIE";
/** Below the kinds (`o6beMa`). */
export const PRIVACY_TEXT = "Powiadomienie może pokazać kwotę i sprzedawcę — także na zablokowanym ekranie.";

/**
 * NOT FROM A FRAME (no frame shows it; flagged for /pm-cpo in the P2 report): the caption under the
 * disabled button when the build has no VAPID public key.
 */
export const UNAVAILABLE_TEXT = "Powiadomienia są chwilowo niedostępne.";
/** NOT FROM A FRAME (flagged): a subscribe or unsubscribe that did not go through. */
export const DEVICE_FAILED_TEXT = "Nie udało się — spróbuj ponownie.";
/**
 * NOT FROM A FRAME (flagged): the endpoint is already stored for the other member (the unique
 * endpoint of P1: one device's subscription belongs to one member at a time).
 */
export const DEVICE_TAKEN_TEXT = "Ten telefon odbiera już powiadomienia drugiej osoby.";

// ---------------------------------------------------------------------------
// The kinds (§4.1, §4.2)
// ---------------------------------------------------------------------------

/** Each kind's row: title and the meta line under it (frame N1a, rows `xu5JB`…`d3M31`). */
export const KIND_TITLES: Readonly<Record<NotificationKind, string>> = {
  new_rows: "Nowe transakcje",
  broken: "Coś przestało działać",
  deadline: "Zbliża się termin",
  large_spend: "Duży wydatek",
  month_ready: "Miesiąc gotowy do zamknięcia",
};

/** The meta lines of the kinds whose line does not depend on a setting. */
export const KIND_METAS: Readonly<Record<"broken" | "deadline" | "month_ready", string>> = {
  broken: "bank bez nowych danych, synchronizacja, kopia zapasowa",
  deadline: "zgoda banku wygasa za 14 i 3 dni",
  month_ready: "gdy lista kontrolna jest cała zielona",
};

/** (a)'s two modes, as the row's meta line and the mode sheet's options (brief: the frame note). */
export const NEW_ROWS_MODE_TEXT: Readonly<Record<NewRowsMode, string>> = {
  per_sync: "po każdej synchronizacji (7:00, 13:00, 20:00)",
  daily: "raz dziennie po 20:00",
};

export const NEW_ROWS_MODES: readonly NewRowsMode[] = ["per_sync", "daily"];

export function isNewRowsMode(value: unknown): value is NewRowsMode {
  return value === "per_sync" || value === "daily";
}

/** „Tryb ›” (`C5AGE`) and „Próg ›” (`iDHWJ`). */
export const MODE_LINK_TEXT = "Tryb ›";
export const THRESHOLD_LINK_TEXT = "Próg ›";

/** NOT FROM A FRAME (no sheet is framed; flagged): the two sheets' titles and the field's words. */
export const MODE_SHEET_TITLE = "Nowe transakcje";
export const THRESHOLD_SHEET_TITLE = "Próg dużego wydatku";
export const THRESHOLD_FIELD_LABEL = "Kwota w złotych";
export const THRESHOLD_INVALID_TEXT = "Wpisz pełne złote, więcej niż zero.";
export const SAVE_TEXT = "Zapisz";
export const SETTING_FAILED_TEXT = "Nie udało się zapisać — spróbuj ponownie";

// ---------------------------------------------------------------------------
// The threshold (whole złoty, > 0; stored in grosze)
// ---------------------------------------------------------------------------

/**
 * The amount field's text as grosze: whole złoty only, digits with optional spaces (an ordinary or a
 * non-breaking one) between them, more than zero. Anything else — a decimal point or comma, a sign,
 * letters, empty — is null.
 */
export function parseThresholdZloty(text: string): number | null {
  const compact = text.replace(/[\s ]+/g, " ").trim();
  if (!/^\d+(?: \d+)*$/.test(compact)) return null;
  const zloty = Number(compact.replace(/ /g, ""));
  if (!Number.isSafeInteger(zloty) || zloty <= 0) return null;
  const minor = zloty * 100;
  return Number.isSafeInteger(minor) ? minor : null;
}

/** Whether `minor` is a threshold the screen may store: a safe integer of whole złoty, > 0. */
export function isThresholdMinor(minor: unknown): minor is number {
  return typeof minor === "number" && Number.isSafeInteger(minor) && minor > 0 && minor % 100 === 0;
}

/**
 * `100000` → `1 000 zł`, with U+00A0 as the thousands separator and before „zł”, so the amount never
 * breaks across lines (the nbsp defect /pm-cpo found on #153). A stored value that is not whole złoty
 * (written out of band) is shown with its grosze.
 */
export function formatThreshold(minor: number): string {
  const number =
    minor % 100 === 0
      ? String(Math.floor(Math.abs(minor) / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, THOUSANDS_SEPARATOR)
      : formatMagnitude(minor);
  return `${number} zł`;
}

/** The threshold as the field shows it when the sheet opens: whole złoty, no grouping. */
export function thresholdFieldText(minor: number): string {
  return minor % 100 === 0 ? String(minor / 100) : "";
}

/** (e)'s meta line: `od 1 000 zł`. */
export function largeSpendMeta(minor: number): string {
  return `od ${formatThreshold(minor)}`;
}

// ---------------------------------------------------------------------------
// The subscription a Server Action accepts
// ---------------------------------------------------------------------------

/** P1's key shapes (20261025110000, `push_subscriptions_p256dh_check` / `_auth_check`). */
const P256DH = /^[A-Za-z0-9_-]{87}=?$/;
const AUTH = /^[A-Za-z0-9_-]{22}(==)?$/;

export interface SubscriptionInput {
  endpoint: string;
  p256dh: string;
  auth: string;
}

/**
 * `PushSubscription.toJSON()`'s shape (`{endpoint, keys: {p256dh, auth}}`) as a row to store, or
 * null. The endpoint must pass {@link isAllowedPushEndpoint} with no extra origins — https on
 * Apple's push hosts only, in every environment — and the keys P1's check constraints.
 */
export function parseSubscription(input: unknown): SubscriptionInput | null {
  if (typeof input !== "object" || input === null) return null;
  const { endpoint, keys } = input as { endpoint?: unknown; keys?: unknown };
  if (typeof endpoint !== "string" || !isAllowedPushEndpoint(endpoint)) return null;
  if (typeof keys !== "object" || keys === null) return null;
  const { p256dh, auth } = keys as { p256dh?: unknown; auth?: unknown };
  if (typeof p256dh !== "string" || !P256DH.test(p256dh)) return null;
  if (typeof auth !== "string" || !AUTH.test(auth)) return null;
  return { endpoint, p256dh, auth };
}

/** An endpoint the screen may ask about or delete: the same rule as storing one. */
export function isStorableEndpoint(endpoint: unknown): endpoint is string {
  return typeof endpoint === "string" && isAllowedPushEndpoint(endpoint);
}

// ---------------------------------------------------------------------------
// The VAPID public key
// ---------------------------------------------------------------------------

/**
 * `NEXT_PUBLIC_VAPID_PUBLIC_KEY` (base64url of the raw P-256 point, scripts/vapid-keys) as the
 * `applicationServerKey` bytes: 65 octets starting 0x04. Missing, blank or malformed is null — the
 * screen then shows the `unavailable` block.
 */
export function applicationServerKey(text: string | undefined | null): Uint8Array<ArrayBuffer> | null {
  if (typeof text !== "string" || text.trim() === "") return null;
  const bytes = base64UrlDecode(text.trim());
  if (bytes === null || bytes.length !== 65 || bytes[0] !== 0x04) return null;
  return bytes;
}

// The notification tap marker lives in `marker.ts` (the app shell imports it alone).
export { NOTIFICATION_MARKER } from "./marker.ts";
