/**
 * #229 round 2 (verifier, 2026-11-06) — F2: no query value of the address leaves, by any name PostHog gives it.
 *
 * Written from `.ai/design/usage-events.md` §0 (query values are never sent) and the round-2 brief: campaign values
 * (`utm_*`, `gclid`, `fbclid`, …, bare or as `$session_entry_` / `$initial_`) in no property, no `$set`, no `$set_once`,
 * on any event. The names are PostHog's own lists (`@posthog/browser-common/dist/utils/event-utils.mjs`
 * `CAMPAIGN_PARAMS`, posthog-js@1.438.12), not the scrubber's: a test that copied the scrubber's list would pass
 * whatever it missed. Also the other query-derived value that file builds: `ph_keyword`, the `q=` (Yahoo: `p=`) of a
 * search-engine referrer (`_getSearchInfoFromReferrer`), copied into `$initial_…` and `$session_entry_…` the same way.
 *
 * Pure: no database, no network. Every value is invented.
 */
import { describe, expect, it } from 'vitest';
import { EVENTS } from '../../supabase/functions/_shared/usage/catalogue.ts';
import { scrubCaptured } from '../../supabase/functions/_shared/usage/scrub.ts';
import { validProps } from './contract';

/** posthog-js@1.438.12 `CAMPAIGN_PARAMS` (with `PERSONAL_DATA_CAMPAIGN_PARAMS`), as the library lists them. */
const POSTHOG_CAMPAIGN = [
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'gad_source', 'mc_cid',
  'gclid', 'gclsrc', 'dclid', 'gbraid', 'wbraid', 'fbclid', 'msclkid', 'twclid', 'li_fat_id', 'igshid', 'ttclid',
  'rdt_cid', 'epik', 'qclid', 'sccid', 'oppref', 'bfcid', 'irclid', '_kx',
];
/** How PostHog names one of them: bare (event and `$set_once` person props), session entry, first touch. */
const forms = (name: string) => [name, `$session_entry_${name}`, `$initial_${name}`];
const SECRET = 'Zqxcampaignsecret';
const KEYWORD = 'zqxtyped keyword';
const KINDS = ['screen_viewed', 'app_opened', 'category_changed', '$identify', '$pageview', '$pageleave', '$web_vitals', '$dead_click', '$$heatmap'];
const HEATMAP = { '/transakcje': [{ x: 1, y: 2, target_fixed: false, type: 'click' }] };

function bag(names: string[], value: string): Record<string, string> {
  return Object.fromEntries(names.flatMap(forms).map((key) => [key, value]));
}
function captured(event: string, extra: Record<string, unknown>) {
  return {
    event,
    properties: { $current_url: 'http://localhost:3100/transakcje', $heatmap_data: HEATMAP, ...extra },
    $set: { ...extra },
    $set_once: { ...extra },
  };
}
/** Where `needle` survives in `value`, as dotted paths. */
function carriers(value: unknown, needle: string, path = ''): string[] {
  if (typeof value === 'string') return value.includes(needle) ? [path] : [];
  if (Array.isArray(value)) return value.flatMap((entry, i) => carriers(entry, needle, `${path}[${i}]`));
  if (value !== null && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, entry]) => [
      ...(key.includes(needle) ? [`${path}.<key ${key}>`] : []),
      ...carriers(entry, needle, path === '' ? key : `${path}.${key}`),
    ]);
  }
  return [];
}

describe('F2 §0: a campaign value of the address leaves in no property, $set or $set_once, on any event', () => {
  it.each(KINDS)('%s: every PostHog campaign name, bare, $session_entry_ and $initial_', (event) => {
    const result = scrubCaptured(captured(event, bag(POSTHOG_CAMPAIGN, SECRET)));
    expect(result, 'the event itself still leaves').not.toBeNull();
    expect(carriers(result, SECRET)).toEqual([]);
  });

  it.each(KINDS)('%s: the names go, not only the values (no key of a campaign name is kept with any value)', (event) => {
    const result = scrubCaptured(captured(event, bag(POSTHOG_CAMPAIGN, '')))!;
    for (const part of ['properties', '$set', '$set_once'] as const) {
      const keys = Object.keys((result[part] ?? {}) as object);
      expect(keys.filter((key) => POSTHOG_CAMPAIGN.some((name) => forms(name).includes(key))), part).toEqual([]);
    }
  });

  it('the li_fat_id PostHog reads from a cookie goes the same way', () => {
    const result = scrubCaptured(captured('$identify', { li_fat_id: SECRET, $initial_li_fat_id: SECRET, $session_entry_li_fat_id: SECRET }));
    expect(carriers(result, SECRET)).toEqual([]);
  });
});

describe('F2 §0, beyond the name list: the referrer\'s search keyword (ph_keyword) is a query value too', () => {
  // posthog-js copies `?q=` of a google/bing/duckduckgo referrer (`?p=` of yahoo) into `ph_keyword`, and, through
  // `getPersonPropsFromInfo`, into `$initial_ph_keyword` ($set_once) and `$session_entry_ph_keyword` (every event).
  it.each(KINDS)('%s: ph_keyword, $session_entry_ph_keyword, $initial_ph_keyword carry no typed keyword', (event) => {
    const result = scrubCaptured(captured(event, {
      ph_keyword: KEYWORD, $session_entry_ph_keyword: KEYWORD, $initial_ph_keyword: KEYWORD,
      $search_engine: 'google', $session_entry_search_engine: 'google',
    }));
    expect(carriers(result, KEYWORD)).toEqual([]);
  });

  it.each(KINDS)('%s: a search-engine referrer URL keeps no query', (event) => {
    const referrer = `https://www.google.com/search?q=${encodeURIComponent(KEYWORD)}`;
    const result = scrubCaptured(captured(event, { $referrer: referrer, $session_entry_referrer: referrer, $initial_referrer: referrer }));
    expect(carriers(result, 'zqxtyped')).toEqual([]);
  });
});

describe('F2 no over-reach: FinHub\'s own properties are not dropped by the campaign rule', () => {
  it.each(Object.keys(EVENTS))('%s keeps every property of a valid payload', (name) => {
    const properties = validProps(name);
    const result = scrubCaptured({ event: name, properties });
    expect(result).not.toBeNull();
    expect(Object.keys(result!.properties).sort()).toEqual(Object.keys(properties).sort());
  });
});
