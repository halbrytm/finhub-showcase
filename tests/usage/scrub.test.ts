import { expect, it } from 'vitest';
import { scrubCaptured, scrubString } from '../../supabase/functions/_shared/usage/scrub.ts';
import { UUID, VALID } from './contract';

it('A2: SDK URLs and paths are scrubbed recursively, including initial-person properties', () => {
  const path = `/transakcje/${UUID}?q=private#private`;
  const url = `https://finhub.example.invalid${path}`;
  const captured = { event: 'screen_viewed', properties: { $current_url: url, $pathname: path, $referrer: url, $session_entry_url: url, nested: [{ url, path }] }, $set: { url }, $set_once: { $initial_current_url: url, $initial_referrer: url } };
  const result = scrubCaptured(captured);
  expect(result).toEqual({ event: 'screen_viewed', properties: { $current_url: '/transakcje/[id]', $pathname: '/transakcje/[id]', $referrer: '/transakcje/[id]', $session_entry_url: '/transakcje/[id]', nested: [{ url: '/transakcje/[id]', path: '/transakcje/[id]' }] }, $set: { url: '/transakcje/[id]' }, $set_once: { $initial_current_url: '/transakcje/[id]', $initial_referrer: '/transakcje/[id]' } });
  expect(JSON.stringify(result)).not.toContain(UUID);
  expect(JSON.stringify(result)).not.toContain('private');
  expect(captured.properties.$current_url).toBe(url);
});
it('A2: external-origin and malformed URLs cannot retain a uuid path', () => {
  for (const value of [`https://another.example.invalid/transakcje/${UUID}`, `https://another.example.invalid/${UUID}`, `/unknown/${UUID}`, `file:///transakcje/${UUID}`, `https://[bad/${UUID}`]) {
    const result = scrubString(value);
    expect(result).not.toContain(UUID);
    expect(result).not.toContain('?');
  }
  expect(scrubString('cold')).toBe('cold');
  expect(scrubString('/miesiac?q=private')).toBe('/miesiac');
});
it('A2: row ids anywhere in a URL, including its origin, never leave', () => {
  // Referrers can originate anywhere; an id in a hostname is still an id.
  const value = `https://${UUID}.example.invalid/transakcje/${UUID}`;
  expect(JSON.stringify(scrubCaptured({ event: 'screen_viewed', properties: { $referrer: value } }))).not.toContain(UUID);
});
it.each([
  ['https://finhub.example.invalid/transakcje/' + UUID + '?q=private#private', '/transakcje/[id]'],
  ['http://' + UUID + '.example.invalid:8123/transakcje/' + UUID, '/transakcje/[id]'],
  ['https://invented-user:invented-password@another.example.invalid/miesiac?q=private', '/miesiac'],
  ['https://' + UUID + '.example.invalid/unknown/' + UUID + '?q=private#private', 'other'],
])('A2: no http(s) URL keeps its origin: %s', (url, expected) => {
  expect(scrubString(url)).toBe(expected);
  expect(scrubCaptured({ event: 'screen_viewed', properties: { nested: [{ url }] } }))
    .toEqual({ event: 'screen_viewed', properties: { nested: [{ url: expected }] } });
});
it.each([
  `https:finhub.example.invalid/transakcje/${UUID}?q=private#private`,
  `https:/finhub.example.invalid/transakcje/${UUID}?q=private#private`,
])('A2: every http(s) URL is reduced to a route or other, even without double slash: %s', (url) => {
  // The platform accepts these as absolute HTTPS URLs, not ordinary strings.
  expect(new URL(url).protocol).toBe('https:');
  const captured = { event: 'screen_viewed', properties: { $current_url: url } };
  const result = scrubCaptured(captured);
  expect(['/transakcje/[id]', 'other']).toContain(result?.properties.$current_url);
  expect(JSON.stringify(result)).not.toContain(UUID);
  expect(JSON.stringify(result)).not.toContain('private');
  expect(captured.properties.$current_url).toBe(url);
});
// #229 B (justified change, verifier 2026-11-06): §0 „PostHog's own capture” lets exactly five library events pass —
// `$pageview`, `$pageleave`, `$web_vitals`, `$dead_click`, `$$heatmap` — so they moved out of the dropped list. A
// `$$heatmap` with no points carries nothing and may be dropped; the other four pass even when empty.
it('A2: before_send drops every non-catalogue event except identify and the five kinds of §0 „PostHog own capture”', () => {
  for (const event of ['$autocapture', '$snapshot', '$exception', '$heatmaps_data', '$heatmap', '$rageclick', '$dead_swipe', '$web_vital', '$feature_flag_called', '$set', '$groupidentify', '$create_alias', 'survey shown', '$opt_in', '$pageview ', '$PAGEVIEW', 'unknown', '__proto__', 'constructor']) expect(scrubCaptured({ event, properties: {} }), event).toBeNull();
  for (const event of [...Object.keys(VALID), '$identify']) expect(scrubCaptured({ event, properties: {} })).toEqual({ event, properties: {} });
  for (const event of ['$pageview', '$pageleave', '$web_vitals', '$dead_click']) expect(scrubCaptured({ event, properties: {} }), event).not.toBeNull();
});
