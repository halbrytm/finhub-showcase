/**
 * Selects which per-bank page mapper normalises a page, by
 * `bank_connections.institution_name` — the same string
 * `scripts/bootstrap-connection/index.ts` writes from
 * `bankConsentConfig(...).name`, and the same keys as `SUPPORTED_BANKS` in
 * `../eb/consent.ts` ("Lazur", "Orbita", "Iskra Bank" — the last
 * added by #157 Iskra-2, mapped by ./iskra.ts). Step 2.1 of
 * .ai/specs/2026-09-16-eb-sync-and-history-import.md, decision D2.1-A
 * (`/cto`'s brief for the step).
 *
 * Pure and dependency-free, per AGENTS.md's `_shared` convention — no
 * fetch, no database call, no clock. `supabase/functions/sync/index.ts`
 * is the only caller; it reads `institution_name` for the connection a
 * page belongs to and calls this before normalising that page.
 *
 * Deliberately throws, never falls back to Lazur's mapper, for any name
 * outside the known banks: silently normalising an unrecognised
 * institution's page with Lazur's rules would mislabel it as Lazur data
 * rather than fail the way a genuinely unsupported bank should. The
 * caller (`sync/index.ts`) lets this throw propagate exactly like any
 * other thrown failure inside one connection's processing — isolated to
 * that connection (AC19/D1.7-D, already built at step 1.7), recorded as
 * that connection's failure, with the run continuing for every other
 * connection. The page that triggered the throw is unaffected: its raw
 * row is already durable in `raw_payloads` (AC4) by the time this
 * function is ever called, because `sync/index.ts` only calls it after
 * that page's raw row has been stored.
 */
import { normaliseIngPage } from "./iskra.ts";
import { normaliseLazurPage } from "./lazur.ts";
import { normaliseOrbitaPage } from "./orbita.ts";
import type { PageContext, PageNormaliseResult } from "./transaction.ts";

export type PageMapper = (page: unknown, context: PageContext) => PageNormaliseResult;

export function mapperFor(institutionName: string): PageMapper {
  switch (institutionName) {
    case "Lazur":
      return normaliseLazurPage;
    case "Orbita":
      return normaliseOrbitaPage;
    // #157: `SUPPORTED_BANKS["Iskra Bank"].name` (../eb/consent.ts), the
    // string the bootstrap stores as `bank_connections.institution_name`.
    case "Iskra Bank":
      return normaliseIngPage;
    default:
      throw new Error(`normalise: unknown institution "${institutionName}"`);
  }
}
