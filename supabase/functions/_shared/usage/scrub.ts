/**
 * The last gate before an event leaves the browser (#120): what `posthog-js` adds to an event by
 * itself, after `sanitize` has passed FinHub's own properties.
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/").
 *
 * `posthog-js` puts the page's address on every event, whatever the event: `$current_url`,
 * `$pathname`, the session's entry URL, and the first URL and referrer as `$set_once` person
 * properties. In this app an address can be `/transakcje/<id>`, and §0 of
 * `.ai/design/usage-events.md` sends no row id, "so ids never leak through a URL". So every string
 * that is a URL or a path, anywhere in the event, is cut to its route template here. And only
 * FinHub's own events and the identify call leave: whatever else the library might capture by
 * itself, now or in a later version, is dropped.
 *
 * The exception, since 2026-11-06 (`docs/decisions/2026-11-06-posthog-own-capture-masked.md`,
 * `.ai/design/usage-events.md` §0 "PostHog's own capture"): five of the library's own events,
 * `$pageview`, `$pageleave`, `$web_vitals`, `$dead_click` and `$$heatmap`, may leave. For each of
 * them (`OWN_EVENTS`) only an allowlist of properties is kept; whatever else the library puts on
 * the event is dropped, the page title included. Every URL becomes a route template, an element
 * keeps its tag and its position among its siblings and nothing else (the library's masking
 * options already leave no text and no attribute value; this is the second wall), and the
 * numbers stay numbers. Any other event name, and any property not listed, is dropped.
 */

import { isEventName } from "./catalogue.ts";
import { isRouteTemplate, OTHER_ROUTE, routeTemplate } from "./routes.ts";

/** The shape of an event `posthog-js` hands to `before_send` (its `CaptureResult`). */
export interface CapturedEvent {
  event: string;
  properties: Record<string, unknown>;
  $set?: Record<string, unknown>;
  $set_once?: Record<string, unknown>;
}

/** The library's own event for `identify()`: it links the member's profile name to the browser. */
export const IDENTIFY_EVENT = "$identify";

/** A string that starts with a URL scheme (`https:`, `https:/`, `file://`, …), whether or not `//`
 * follows it: the URL parser accepts `https:host/path` as an absolute https URL. */
const SCHEME_PREFIX = /^[a-z][a-z0-9+.-]*:/i;

/** Any string that starts with a URL scheme is treated as a URL. An http(s) URL never keeps its
 * origin, whoever's it is — a hostname can carry an id as well as a path can: it becomes only its
 * path's route template, with no query and no fragment, or `other` when the path is none of the app's
 * routes. Any other URL (another scheme, one that does not parse) is `other`. A path becomes its route
 * template; any other string is kept. */
export function scrubString(value: string): string {
  // The URL parser drops leading spaces and control characters, and tabs and newlines anywhere, so
  // ` https:…` and `ht\ntps:…` parse as https too; test the string as the parser reads it. A string
  // with `://` anywhere in it is treated as a URL as well (and, failing to parse, becomes `other`).
  const asParsed = value.replace(/[\t\n\r]/g, "").replace(/^[\u0000-\u0020]+/, "");
  if (SCHEME_PREFIX.test(asParsed) || value.includes("://")) {
    try {
      const url = new URL(value);
      if (url.protocol !== "http:" && url.protocol !== "https:") return OTHER_ROUTE;
      return routeTemplate(url.pathname);
    } catch {
      return OTHER_ROUTE;
    }
  }
  return value.startsWith("/") ? routeTemplate(value) : value;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function scrubValue(value: unknown): unknown {
  if (typeof value === "string") return scrubString(value);
  if (Array.isArray(value)) return value.map(scrubValue);
  if (isPlainObject(value)) return scrubRecord(value);
  return value;
}

function scrubRecord(record: Record<string, unknown>): Record<string, unknown> {
  const scrubbed: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) scrubbed[key] = scrubValue(value);
  return scrubbed;
}

// ---- The library's own events (2026-11-06) --------------------------------------------------------

const DIRECT_REFERRER = "$direct";

/** A URL or a path as its route template; anything that is not one of the app's screens, or is not
 * a string, is `other`. `$direct` is the library's word for "no referrer" and stays as it is. */
function routeOf(value: unknown): string {
  if (typeof value !== "string") return OTHER_ROUTE;
  if (value === DIRECT_REFERRER) return value;
  const scrubbed = scrubString(value);
  return isRouteTemplate(scrubbed) ? scrubbed : OTHER_ROUTE;
}

/** How one property of a library event is kept. */
type Rule =
  | "route" // a URL or a path, reduced to its route template
  | "number" // a finite number
  | "boolean"
  | { oneOf: readonly string[] } // a string from a fixed list
  | "elements" // `$elements`: tag and sibling position only
  | "elementsChain" // `$elements_chain`: kept only when it has no text, class, id or attribute
  | "webVital" // `$web_vitals_<name>_event`: the metric's own numbers
  | "heatmap"; // `$heatmap_data`: the keys are page URLs

interface OwnEvent {
  keep: ReadonlyMap<string, Rule>;
  /** The event is dropped when this property is absent after scrubbing (an empty heatmap). */
  requires?: string;
}

/** What `posthog-js@1.438.12` puts on every event that ingestion or a session needs, none of it a
 * URL, text or a record: `calculateEventProperties` in `lib/src/posthog-core.js`, and
 * `getEventProperties` in `@posthog/browser-common/dist/utils/event-utils.mjs`. Kept as primitives. */
const ENVELOPE: ReadonlySet<string> = new Set([
  "token",
  "distinct_id",
  "$device_id",
  "$user_state",
  "$session_id",
  "$window_id",
  "$is_identified",
  "$process_person_profile",
  "$lib",
  "$lib_version",
  "$insert_id",
  "$time",
  "$os",
  "$os_version",
  "$browser",
  "$browser_version",
  "$device",
  "$device_type",
  "$timezone",
  "$timezone_offset",
  "$browser_language",
  "$browser_language_prefix",
  "$screen_height",
  "$screen_width",
  "$viewport_height",
  "$viewport_width",
  "$raw_user_agent",
  "$webview_app",
  "$webview_app_version",
]);

/** The URL properties of an event about a page. Hosts (`$host`, `$referring_domain`) are not among
 * them: a host is not a route. */
const PAGE: readonly (readonly [string, Rule])[] = [
  ["$current_url", "route"],
  ["$pathname", "route"],
  ["$referrer", "route"],
];

const WEB_VITALS = ["LCP", "CLS", "FCP", "INP"] as const;

function ownEvent(rules: readonly (readonly [string, Rule])[], requires?: string): OwnEvent {
  return { keep: new Map(rules), requires };
}

/** `_checkClicks` and `_captureDeadClick` in `lib/src/entrypoints/dead-clicks-autocapture.js`: the
 * `$dead_click_*` timing keys. `$dead_swipe_*` is not listed: a dead swipe is not captured. */
const DEAD_CLICK_TIMINGS = [
  "last_mutation_timestamp",
  "event_timestamp",
  "scroll_timeout",
  "mutation_timeout",
  "absolute_timeout",
  "selection_changed_timeout",
  "visibility_changed_timeout",
  "scroll_delay_ms",
  "mutation_delay_ms",
  "absolute_delay_ms",
  "selection_changed_delay_ms",
  "visibility_changed_delay_ms",
  "focus_changed_delay_ms",
] as const;

const OWN_EVENTS: ReadonlyMap<string, OwnEvent> = new Map([
  [
    // `lib/src/page-view.js` (`$pageview_id`, `$prev_pageview_id` and the scroll properties are
    // not kept), `history-autocapture.js` (`navigation_type`), `posthog-core.js` (`title`, not kept).
    // `_previousPageViewProperties` puts the previous page's path and time on it on both events.
    "$pageview",
    ownEvent([
      ...PAGE,
      ["$prev_pageview_pathname", "route"],
      ["$prev_pageview_duration", "number"],
      ["navigation_type", { oneOf: ["pushState", "replaceState", "popstate", "hashchange"] }],
    ]),
  ],
  [
    "$pageleave",
    ownEvent([...PAGE, ["$prev_pageview_pathname", "route"], ["$prev_pageview_duration", "number"]]),
  ],
  [
    // `_flushToCapture` in `lib/src/extensions/web-vitals/index.js`.
    "$web_vitals",
    ownEvent([
      ["$current_url", "route"],
      ...WEB_VITALS.flatMap((name): (readonly [string, Rule])[] => [
        [`$web_vitals_${name}_value`, "number"],
        [`$web_vitals_${name}_event`, "webVital"],
      ]),
    ]),
  ],
  [
    // `_captureDeadClick` in `lib/src/entrypoints/dead-clicks-autocapture.js`, and
    // `autocapturePropertiesForElement` in `lib/src/autocapture.js`.
    "$dead_click",
    ownEvent([
      ...PAGE,
      ["$event_type", { oneOf: ["click"] }],
      ["$ce_version", "number"],
      ["$elements", "elements"],
      ["$elements_chain", "elementsChain"],
      ...DEAD_CLICK_TIMINGS.map((key): readonly [string, Rule] => [
        `$dead_click_${key}`,
        key.endsWith("_timeout") ? "boolean" : "number",
      ]),
    ]),
  ],
  [
    // `_flush` in `lib/src/heatmaps.js`.
    "$$heatmap",
    ownEvent([...PAGE, ["$heatmap_data", "heatmap"]], "$heatmap_data"),
  ],
]);

const TAG_NAME = /^[a-z][a-z0-9-]*$/;
/** `getPropertiesFromElement` in `lib/src/autocapture.js`, and `getElementsChainString` in
 * `@posthog/browser-common/dist/utils/autocapture-utils.mjs`, with every text and attribute masked:
 * `tag:nth-child="N"nth-of-type="M"`, elements joined by `;`. */
const CHAIN_ELEMENT = '[a-z][a-z0-9-]*:nth-child="\\d+"nth-of-type="\\d+"';
const ELEMENTS_CHAIN = new RegExp(`^${CHAIN_ELEMENT}(?:;${CHAIN_ELEMENT})*$`);

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function scrubElements(value: unknown): Record<string, unknown>[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const elements: Record<string, unknown>[] = [];
  for (const element of value) {
    if (!isPlainObject(element)) continue;
    const { tag_name, nth_child, nth_of_type } = element;
    if (typeof tag_name !== "string" || !TAG_NAME.test(tag_name)) continue;
    if (!isCount(nth_child) || !isCount(nth_of_type)) continue;
    elements.push({ tag_name, nth_child, nth_of_type });
  }
  return elements;
}

const VITAL_RATINGS: readonly string[] = ["good", "needs-improvement", "poor"];
const VITAL_NAVIGATION_TYPES: readonly string[] = [
  "navigate",
  "reload",
  "back-forward",
  "back-forward-cache",
  "prerender",
  "restore",
  "soft-navigation",
];

/** A `web-vitals` `Metric` (`node_modules/web-vitals/dist/modules/types/base.d.ts`) as `_addToBuffer`
 * stores it: the name, value, delta, rating and navigation type, the URLs as route templates, and the
 * session and window ids the envelope carries. Its `id`, `navigationId`, `entries` and `attribution`
 * (an element selector, a resource URL) are not kept. */
function scrubVital(value: unknown): Record<string, unknown> | undefined {
  if (!isPlainObject(value)) return undefined;
  const vital: Record<string, unknown> = {};
  if (typeof value.name === "string" && (WEB_VITALS as readonly string[]).includes(value.name)) vital.name = value.name;
  if (isFiniteNumber(value.value)) vital.value = value.value;
  if (isFiniteNumber(value.delta)) vital.delta = value.delta;
  if (typeof value.rating === "string" && VITAL_RATINGS.includes(value.rating)) vital.rating = value.rating;
  if (typeof value.navigationType === "string" && VITAL_NAVIGATION_TYPES.includes(value.navigationType)) {
    vital.navigationType = value.navigationType;
  }
  if (isFiniteNumber(value.timestamp)) vital.timestamp = value.timestamp;
  if (typeof value.$current_url === "string") vital.$current_url = routeOf(value.$current_url);
  if (typeof value.navigationURL === "string") vital.navigationURL = routeOf(value.navigationURL);
  if (typeof value.$session_id === "string") vital.$session_id = value.$session_id;
  if (typeof value.$window_id === "string") vital.$window_id = value.$window_id;
  return "name" in vital && "value" in vital ? vital : undefined;
}

const HEATMAP_TYPES: readonly string[] = ["click", "rageclick", "deadclick", "mousemove"];

/** `$heatmap_data` is `{ [page URL]: point[] }` (`_capture` in `lib/src/heatmaps.js`): the URL is a
 * key, so a scrub of values alone would leave it. Each key becomes a route template, pages that share
 * one are merged, and a point keeps its coordinates, whether its target was fixed, and its kind. */
function scrubHeatmap(value: unknown): Record<string, unknown[]> | undefined {
  if (!isPlainObject(value)) return undefined;
  const pages = new Map<string, unknown[]>();
  for (const [url, points] of Object.entries(value)) {
    if (!Array.isArray(points)) continue;
    const kept: unknown[] = [];
    for (const point of points) {
      if (!isPlainObject(point)) continue;
      const { x, y, target_fixed, type } = point;
      if (!isFiniteNumber(x) || !isFiniteNumber(y) || typeof target_fixed !== "boolean") continue;
      if (typeof type !== "string" || !HEATMAP_TYPES.includes(type)) continue;
      kept.push({ x, y, target_fixed, type });
    }
    if (kept.length === 0) continue;
    const page = routeOf(url);
    pages.set(page, [...(pages.get(page) ?? []), ...kept]);
  }
  return pages.size === 0 ? undefined : Object.fromEntries(pages);
}

function applyRule(rule: Rule, value: unknown): unknown {
  if (rule === "route") return typeof value === "string" ? routeOf(value) : undefined;
  if (rule === "number") return isFiniteNumber(value) ? value : undefined;
  if (rule === "boolean") return typeof value === "boolean" ? value : undefined;
  if (rule === "elements") return scrubElements(value);
  if (rule === "elementsChain") return typeof value === "string" && ELEMENTS_CHAIN.test(value) ? value : undefined;
  if (rule === "webVital") return scrubVital(value);
  if (rule === "heatmap") return scrubHeatmap(value);
  return typeof value === "string" && rule.oneOf.includes(value) ? value : undefined;
}

/** Only what `own` lists, and the envelope's primitives. */
function scrubOwnProperties(own: OwnEvent, properties: Record<string, unknown>): Record<string, unknown> {
  const kept: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(properties)) {
    const rule = own.keep.get(key);
    if (rule !== undefined) {
      const scrubbed = applyRule(rule, value);
      if (scrubbed !== undefined) kept[key] = scrubbed;
    } else if (ENVELOPE.has(key) && ["string", "number", "boolean"].includes(typeof value)) {
      kept[key] = scrubValue(value);
    }
  }
  return kept;
}

/** `captured` with every URL and path in its properties cut to a route template, or `null` when it
 * is none of FinHub's events, the identify call, or one of the library's own events in `OWN_EVENTS`.
 * A library event keeps only the properties its entry lists. Returns a copy; `captured` is unchanged. */
/**
 * Campaign parameters PostHog copies out of the address (`utm_source=…`, `gclid=…`; the lists in
 * `@posthog/browser-common` `event-utils`), on their own or as `$session_entry_…` / `$initial_…`: values from a query
 * string, which §0 never sends — and `ph_keyword`, the `q=` of a search-engine referrer, i.e. typed search text.
 * Dropped by name, whatever prefix PostHog gives them.
 */
const CAMPAIGN_KEY =
  /(^|_)(utm_[a-z]+|gad_source|mc_cid|gclid|gclsrc|dclid|gbraid|wbraid|fbclid|msclkid|twclid|li_fat_id|igshid|ttclid|rdt_cid|epik|qclid|sccid|oppref|bfcid|irclid|_kx|ph_keyword)$/;

function withoutCampaign(record: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(record).filter(([key]) => !CAMPAIGN_KEY.test(key)));
}

export function scrubCaptured<T extends CapturedEvent>(captured: T): T | null {
  const own = OWN_EVENTS.get(captured.event);
  if (own === undefined && !isEventName(captured.event) && captured.event !== IDENTIFY_EVENT) return null;
  const properties = captured.properties ?? {};
  const kept = withoutCampaign(own === undefined ? scrubRecord(properties) : scrubOwnProperties(own, properties));
  if (own?.requires !== undefined && !(own.requires in kept)) return null;
  const scrubbed: T = { ...captured, properties: kept };
  if (captured.$set) scrubbed.$set = withoutCampaign(scrubRecord(captured.$set));
  if (captured.$set_once) scrubbed.$set_once = withoutCampaign(scrubRecord(captured.$set_once));
  return scrubbed;
}
