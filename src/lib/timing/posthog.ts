// Sends one request's timing (#228) to PostHog EU as a server-side event, so that it is kept: Vercel's
// Hobby plan keeps runtime logs for one hour. It measures and changes nothing. Nothing here may throw
// or reject: a failure is swallowed, and the caller never waits on it before the response is sent
// (it is called from `after`, or handed to it).
//
// What leaves: the event name, `cold`, the instance's age, the process uptime, the Vercel region, the
// total, and per stage a start and a duration in milliseconds. `distinct_id` is the constant "server",
// and `$process_person_profile: false` makes PostHog create no person for it. Never a path beyond what
// the event name says, an id, a user, a household, a header or a cookie.

import type { TimingEvent } from "./stages";

// PostHog's capture endpoint in the EU region (the client's region, `src/lib/usage/client.ts`).
// Ingestion host, not the `eu.posthog.com` UI host.
const CAPTURE_URL = "https://eu.i.posthog.com/i/v0/e/";
const TIMEOUT_MS = 2000;

const EVENT_NAMES: Record<TimingEvent, string> = {
  home_render_timing: "server_home_timing",
  proxy_timing: "server_proxy_timing",
};

export type TimingRecord = {
  event: TimingEvent;
  cold: boolean;
  instance_age_ms: number;
  total_ms: number;
  stages: { stage: string; at_ms: number; ms: number }[];
};

/** A stage name as a property suffix: `member.rpc` becomes `member_rpc`. */
function suffix(stage: string): string {
  return stage.replace(/[^A-Za-z0-9]+/g, "_");
}

function uptimeMs(): number | null {
  try {
    return Math.round(process.uptime() * 1000);
  } catch {
    return null;
  }
}

/** The request body for one timing record. Exported for the unit tests. */
export function buildCapture(record: TimingRecord, apiKey: string) {
  const properties: Record<string, string | number | boolean> = {
    $process_person_profile: false,
    cold: record.cold,
    instance_age_ms: record.instance_age_ms,
    total_ms: record.total_ms,
  };
  const uptime = uptimeMs();
  if (uptime !== null) properties.process_uptime_ms = uptime;
  const region = process.env.VERCEL_REGION;
  if (region) properties.region = region;
  for (const { stage, at_ms, ms } of record.stages) {
    const name = suffix(stage);
    // A stage timed twice keeps its first reading.
    if (`ms_${name}` in properties) continue;
    properties[`ms_${name}`] = ms;
    properties[`at_${name}`] = at_ms;
  }
  return {
    api_key: apiKey,
    event: EVENT_NAMES[record.event],
    distinct_id: "server",
    properties,
  };
}

/** Posts the record; resolves when the request has settled, and never rejects. With no key in the
 * environment (tests, local) it does nothing. */
export async function sendTiming(record: TimingRecord): Promise<void> {
  try {
    const key = process.env.NEXT_PUBLIC_POSTHOG_KEY;
    if (!key) return;
    await fetch(CAPTURE_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(buildCapture(record, key)),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    // dropped: timing never throws
  }
}
