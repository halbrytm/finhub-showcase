/**
 * The gate every usage event passes before it leaves for PostHog (#120; `.ai/design/usage-events.md`
 * §0): only an event of the catalogue, only its declared properties, only values of their declared
 * type. Whatever does not fit is dropped, never coerced.
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/").
 */

import { isEventName, propertiesOf, type PropertySpec } from "./catalogue.ts";
import { isRouteTemplate } from "./routes.ts";

/** A value a sanitised payload can hold. */
export type UsageValue = string | number | boolean | string[];

/** A payload `sanitize` has passed: every key declared, every value of its declared type. */
export type UsagePayload = Record<string, UsageValue>;

function isWholeNonNegative(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** `value` as `spec` allows it, or `undefined` when it does not fit. An array is copied, so the
 * payload never shares it with the caller. */
function accept(spec: PropertySpec, value: unknown): UsageValue | undefined {
  switch (spec.kind) {
    case "enum":
    case "bucket":
      return typeof value === "string" && spec.values.includes(value) ? value : undefined;
    case "enum_list":
      return Array.isArray(value) &&
        value.every((element) => typeof element === "string" && spec.values.includes(element))
        ? [...(value as string[])]
        : undefined;
    case "bool":
      return typeof value === "boolean" ? value : undefined;
    case "ms":
    case "int":
      return isWholeNonNegative(value) ? value : undefined;
    case "route":
      return isRouteTemplate(value) ? value : undefined;
  }
}

/**
 * The payload to send for event `name` with `props`, or `null` when `name` is not an event of the
 * catalogue. Only the properties the catalogue declares for `name` are read — a key it does not
 * declare (`$set`, `$ip`, `distinct_id`, anything) is never copied — and a declared property whose
 * value is outside its type or its list is dropped. A raw path in a route property is dropped too:
 * the caller passes `routeTemplate(path)`, not the path.
 */
export function sanitize(name: string, props: unknown): UsagePayload | null {
  if (!isEventName(name)) return null;
  const source = typeof props === "object" && props !== null ? (props as Record<string, unknown>) : {};
  const payload: UsagePayload = {};
  for (const [key, spec] of Object.entries(propertiesOf(name))) {
    if (!Object.prototype.hasOwnProperty.call(source, key)) continue;
    const value = accept(spec, source[key]);
    if (value !== undefined) payload[key] = value;
  }
  return payload;
}

/** The development fallback of `app_version`. */
export const DEV_VERSION = "dev";

/**
 * §0 `app_version`: the commit's short sha, seven lowercase hex characters, or `dev` when the build
 * names no commit. Anything else is `dev`, so the property can never carry other text.
 */
export function appVersion(raw: string | undefined): string {
  return typeof raw === "string" && /^[0-9a-f]{7}$/.test(raw) ? raw : DEV_VERSION;
}
