import type { PostHog, PostHogConfig } from "posthog-js";
import type { EventName } from "@shared/usage/catalogue.ts";
import { RELAY_PREFIX } from "@shared/usage/relay.ts";
import { appVersion, sanitize, type UsagePayload, type UsageValue } from "@shared/usage/sanitize.ts";
import { scrubCaptured } from "@shared/usage/scrub.ts";

// Usage events (#120; `.ai/design/usage-events.md`, `docs/decisions/2026-10-15-usage-events-go-to-
// posthog-eu.md`): FinHub's own named events to PostHog EU, through FinHub's own relay.
//
// `posthog-js` is never imported up front. `startUsage` loads it with a dynamic import, which the
// mount (`mount.tsx`) calls only after the first screen is shown, so the library costs the first
// screen nothing; events tracked before it arrives wait in a short queue and are sent once, after the
// member is identified. With no project key in the build (`NEXT_PUBLIC_POSTHOG_KEY` unset: tests,
// local development, previews) every call here returns at once: nothing is imported, nothing is
// fetched. The key is a public, write-only project key; the owner set it for Production only.

/**
 * The library's options, each as `posthog-js@1.438.12` names it in
 * `@posthog/types/dist/posthog-config.d.ts`. Autocapture of all clicks, session replay, exceptions,
 * surveys and the rest stay off (§0 "Autocapture and session replay: off"). Since 2026-11-06 the
 * library's own page views and leaves, web vitals, rage clicks, dead clicks and heatmaps are on
 * (§0 "PostHog's own capture", `docs/decisions/2026-11-06-posthog-own-capture-masked.md`), each
 * with its enabling option and its mask named beside it; `scrubCaptured` (`before_send`) is the
 * wall behind the masks. Remote configuration is off, so nothing set in the PostHog project can
 * switch any capture on or off.
 */
export const INIT_OPTIONS = {
  api_host: RELAY_PREFIX,
  ui_host: "https://eu.posthog.com",
  persistence: "localStorage",

  autocapture: false, // clicks, inputs and their text (and so the `$rageclick` event: see `rageclick`)

  // `$pageview` and `$pageleave`. Enabled by `capture_pageview` (posthog-config.d.ts:1347; `history_change`
  // also fires on each route change of this single-page app) and `capture_pageleave` (:1355).
  // Masked by `scrubCaptured`: every URL property becomes a route template, `title` is dropped.
  // `disable_capture_url_hashes` (:1294) strips `#…` at the source as well.
  capture_pageview: "history_change",
  capture_pageleave: true,
  disable_capture_url_hashes: true,
  disable_scroll_properties: true, // scroll depth, added to page leaves (:2122)

  // Web vitals: `capture_performance.web_vitals` (:2035, PerformanceCaptureConfig `web_vitals`).
  // Timings only: `network_timing` is the replay-only network payload capture, and
  // `web_vitals_attribution: false` leaves out the element selector and resource URL a metric's
  // attribution would carry. The measuring code is loaded by `preloadExtensions` below.
  capture_performance: { web_vitals: true, network_timing: false, web_vitals_attribution: false },

  // Rage clicks: `rageclick` (:1231) turns the detection on. With `autocapture` off the library
  // sends no `$rageclick` event (`lib/src/autocapture.js` is the only place that builds it), so a
  // rage click reaches PostHog as a point of type `rageclick` inside `$$heatmap`.
  rageclick: true,
  // Heatmaps: `capture_heatmaps` (:2087). The event is `$$heatmap`; its keys are page URLs, which
  // `scrubCaptured` turns into route templates.
  capture_heatmaps: true,
  // Dead clicks: `capture_dead_clicks` (:2098) as an object, which enables it; dead swipes
  // (`capture_dead_swipes`, DeadClicksAutoCaptureConfig) are a separate event and stay off.
  capture_dead_clicks: { capture_dead_swipes: false },
  // The mask of every element the library describes (`$dead_click`; `autocapture` would too):
  // `mask_all_text` (:1767) leaves out `$el_text`, `mask_all_element_attributes` (:1761) leaves out
  // classes, ids, hrefs and every `attr__*`; what remains is the tag and the position among siblings.
  mask_all_text: true,
  mask_all_element_attributes: true,

  disable_session_recording: true,
  enable_recording_console_log: false,
  capture_exceptions: false,
  capture_webmcp: false,
  logs: { captureConsoleLogs: false },
  metrics: { network: false },
  disable_surveys: true,
  disable_surveys_automatic_display: true,
  disable_product_tours: true,
  disable_conversations: true,
  disable_web_experiments: true,
  opt_in_site_apps: false,
  save_referrer: false,
  save_campaign_params: false,
  // No scripts from PostHog (recorder, surveys, toolbar, site apps), and no `/flags` and remote
  // configuration request, which could otherwise turn a capture on from the project's settings.
  // Web vitals and dead clicks are normally fetched as such scripts (`loadExternalDependency` in
  // `lib/src/entrypoints/external-scripts-loader.js`), which this option refuses; `preloadExtensions`
  // supplies the same code from the installed package instead.
  disable_external_dependency_loading: true,
  advanced_disable_flags: true,

  // The library's own properties carry the page's address; cut every one to its route template,
  // and let nothing but FinHub's events, the identify call and the five library events of §0
  // "PostHog's own capture" leave, each with an allowlist of properties (`@shared/usage/scrub.ts`).
  before_send: scrubCaptured,
} satisfies Partial<PostHogConfig>;

/** At most this many events wait for the library; the earliest are kept, later ones dropped. */
export const QUEUE_LIMIT = 50;

let library: PostHog | null = null;
let loading: Promise<void> | null = null;
let queue: { name: EventName; properties: Record<string, UsageValue> }[] = [];
let person: string | null = null;

function projectKey(): string | null {
  return process.env.NEXT_PUBLIC_POSTHOG_KEY || null;
}

/** §0 `standalone`: opened from the home screen rather than in a browser tab. */
function isStandalone(): boolean {
  if (typeof window === "undefined") return false;
  if (window.matchMedia?.("(display-mode: standalone)").matches) return true;
  return (window.navigator as { standalone?: boolean }).standalone === true; // iOS Safari
}

/** The name this module last identified the browser as; `null` once it has reset to an anonymous
 * identity; `undefined` while it has done neither since the page loaded, when the identity the
 * library restored from storage may still be a previous member's. */
let identified: string | null | undefined = undefined;

/** The member as PostHog's person: the profile name, nothing else. Another name than the browser's
 * current one (two members on one phone) starts a fresh identity rather than merging them. A member
 * with no name starts a fresh, anonymous identity once per page load, whatever identity the library
 * restored from storage, so their events are never attributed to a previous member (the cost, a new
 * anonymous id per visit for an unnamed member, is accepted by /cto: both real members have names). */
function identify(posthog: PostHog, name: string | null): void {
  if (name === null) {
    if (identified === null) return;
    posthog.reset();
    identified = null;
    return;
  }
  if (posthog.get_distinct_id() === name) {
    identified = name;
    return;
  }
  posthog.reset();
  posthog.identify(name);
  identified = name;
}

/**
 * The code of the two captures that `posthog-js` would fetch as scripts from PostHog's servers
 * (web vitals, dead clicks), taken from the installed package: each file in `posthog-js/dist/` is a
 * side-effect script that registers itself on `window.__PosthogExtensions__`, where the library looks
 * before it asks to load anything. With `disable_external_dependency_loading` on, a capture whose
 * code is not registered here never starts. A failure only costs those two captures.
 */
async function preloadExtensions(): Promise<void> {
  try {
    await Promise.all([import("posthog-js/dist/web-vitals"), import("posthog-js/dist/dead-clicks-autocapture")]);
  } catch {
    // Web vitals and dead clicks stay off; the rest of the library does not depend on them.
  }
}

async function load(key: string): Promise<void> {
  try {
    const [{ default: posthog }] = await Promise.all([import("posthog-js"), preloadExtensions()]);
    posthog.init(key, INIT_OPTIONS);
    identify(posthog, person);
    const waiting = queue;
    queue = [];
    for (const { name, properties } of waiting) posthog.capture(name, properties);
    library = posthog;
  } catch {
    // Blocked or offline: the queue keeps waiting, and the next `startUsage` tries again.
    loading = null;
  }
}

/**
 * Loads the library, identifies the member by `name` (their profile name; `null` when they have
 * none, and then the events go out unidentified) and sends what was queued. Called by the mount;
 * calling it again with the same name does nothing.
 */
export function startUsage(name: string | null): Promise<void> {
  const key = projectKey();
  if (key === null) return Promise.resolve();
  person = name?.trim() || null;
  if (library !== null) {
    identify(library, person);
    return Promise.resolve();
  }
  loading ??= load(key);
  return loading;
}

/**
 * Sends usage event `name`. `props` passes `sanitize` (`@shared/usage/sanitize.ts`): an unknown event
 * is not sent, and an undeclared property or a value outside its type is dropped. `app_version` and
 * `standalone` (§0) are added here.
 */
export function track(name: EventName, props: Record<string, unknown> = {}): void {
  if (projectKey() === null) return;
  const payload: UsagePayload | null = sanitize(name, props);
  if (payload === null) return;
  const properties = {
    ...payload,
    app_version: appVersion(process.env.FINHUB_APP_VERSION),
    standalone: isStandalone(),
  };
  if (library !== null) library.capture(name, properties);
  else if (queue.length < QUEUE_LIMIT) queue.push({ name, properties });
}
