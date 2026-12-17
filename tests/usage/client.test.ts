import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { EventName } from '../../supabase/functions/_shared/usage/catalogue.ts';
import { PRIVATE_STRINGS, VALID, validProps } from './contract';

const mock = vi.hoisted(() => ({ imports: 0, id: 'invented-anonymous-device', init: vi.fn(), capture: vi.fn(), identify: vi.fn(), reset: vi.fn() }));
vi.mock('posthog-js', () => {
  mock.imports++;
  return { default: { init: mock.init, capture: mock.capture, identify: mock.identify, reset: mock.reset, get_distinct_id: () => mock.id } };
});
beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  mock.imports = 0;
  mock.id = 'invented-anonymous-device';
  mock.reset.mockImplementation(() => { mock.id = 'fresh-anonymous-device'; });
  mock.identify.mockImplementation((name: string) => { mock.id = name; });
  vi.stubEnv('NEXT_PUBLIC_POSTHOG_KEY', 'phc_invented_test_only');
  vi.stubEnv('FINHUB_APP_VERSION', 'abcdef0');
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Network forbidden in usage tests'); }));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

// #229 B (justified change, verifier 2026-11-06): usage-events.md §0 „PostHog's own capture” (owner „z maskowaniem”) turns
// on `$pageview`/`$pageleave`, web vitals (timings only), dead clicks and heatmaps (rage clicks inside them, so the
// detection is on) with every element's text and attributes masked; autocapture, replay, surveys, flags and remote
// config stay off, and no code is loaded from PostHog's CDN (decision 2026-11-06-posthog-own-capture-masked).
it('A5: init keeps autocapture, replay, surveys, flags and remote config off and turns on only the masked own capture of §0', async () => {
  const client = await import('../../src/lib/usage/client');
  expect(mock.imports).toBe(0);
  await client.startUsage('Invented Member One');
  const options = mock.init.mock.calls[0]![1];
  expect(options.capture_pageview, '$pageview on').toBeTruthy();
  expect(options.capture_pageleave, '$pageleave on').toBe(true);
  expect(options.capture_heatmaps, 'heatmaps on').toBeTruthy();
  expect(options.capture_dead_clicks, 'dead clicks on').toBeTruthy();
  expect(options.capture_performance, 'web vitals on, timings only').toMatchObject({ web_vitals: true, network_timing: false, web_vitals_attribution: false });
  expect(options.mask_all_text, 'element text masked').toBe(true);
  expect(options.mask_all_element_attributes, 'element attributes masked').toBe(true);
  expect(mock.init).toHaveBeenCalledExactlyOnceWith('phc_invented_test_only', expect.objectContaining({
    api_host: '/ingest', ui_host: 'https://eu.posthog.com', persistence: 'localStorage',
    autocapture: false, rageclick: true,
    disable_scroll_properties: true, disable_session_recording: true, enable_recording_console_log: false,
    capture_exceptions: false,
    capture_webmcp: false, logs: { captureConsoleLogs: false }, metrics: { network: false },
    disable_surveys: true, disable_surveys_automatic_display: true, disable_product_tours: true,
    disable_conversations: true, disable_web_experiments: true, opt_in_site_apps: false,
    save_referrer: false, save_campaign_params: false, disable_external_dependency_loading: true,
    advanced_disable_flags: true, before_send: expect.any(Function),
  }));
  const gate = mock.init.mock.calls[0]![1].before_send;
  expect(gate({ event: '$autocapture', properties: { text: 'private' } })).toBeNull();
  expect(gate({ event: '$rageclick', properties: { $el_text: 'private' } })).toBeNull();
  expect(gate({ event: '$snapshot', properties: { $snapshot_data: 'private' } })).toBeNull();
  expect(mock.capture).not.toHaveBeenCalled(); // the mechanism itself emits no screen event
  expect(fetch).not.toHaveBeenCalled();
});
it('queue at 50/51 is bounded and flushed exactly once, after identify', async () => {
  const client = await import('../../src/lib/usage/client');
  for (let i = 0; i < 50; i++) client.track('screen_viewed', { ready_ms: i });
  expect(mock.imports).toBe(0);
  const first = client.startUsage('Invented Member One');
  client.track('screen_viewed', { ready_ms: 50 });
  await Promise.all([first, client.startUsage('Invented Member One')]);
  expect(mock.init).toHaveBeenCalledTimes(1);
  expect(mock.capture.mock.calls.map(call => call[1].ready_ms)).toEqual(Array.from({ length: 50 }, (_, i) => i));
  expect(mock.identify.mock.invocationCallOrder[0]).toBeLessThan(mock.capture.mock.invocationCallOrder[0]!);
  await client.startUsage('Invented Member One');
  expect(mock.capture).toHaveBeenCalledTimes(50);
  client.track('screen_viewed', { ready_ms: 51 });
  expect(mock.capture).toHaveBeenLastCalledWith('screen_viewed', { ready_ms: 51, app_version: 'abcdef0', standalone: false });
});
it('two members on one phone reset identity before identifying, without merge', async () => {
  const client = await import('../../src/lib/usage/client');
  await client.startUsage('  Invented Member One  ');
  await client.startUsage('Invented Member One');
  await client.startUsage('Invented Member Two');
  expect(mock.identify.mock.calls).toEqual([['Invented Member One'], ['Invented Member Two']]);
  expect(mock.reset).toHaveBeenCalledTimes(2);
  for (let i = 0; i < 2; i++) expect(mock.reset.mock.invocationCallOrder[i]).toBeLessThan(mock.identify.mock.invocationCallOrder[i]!);
});
it('switching to an unnamed member cannot attribute their events to the previous member', async () => {
  const client = await import('../../src/lib/usage/client');
  await client.startUsage('Invented Member One');
  await client.startUsage(null);
  client.track('screen_viewed', {});
  expect(mock.id).not.toBe('Invented Member One');
});
it.each([null, '   '])('a fresh module resets the previous stored member before unnamed events (%s)', async (unnamed) => {
  const previousPage = await import('../../src/lib/usage/client');
  await previousPage.startUsage('Invented Member One');
  const storedId = mock.id; // SDK persistence survives a page reload; module memory does not.
  expect(storedId).toBe('Invented Member One');

  vi.resetModules();
  vi.clearAllMocks();
  mock.id = 'invented-device-before-sdk-init';
  mock.init.mockImplementationOnce(() => { mock.id = storedId; });
  const reloadedPage = await import('../../src/lib/usage/client');
  expect(mock.init).not.toHaveBeenCalled();
  const capturedIds: string[] = [];
  mock.capture.mockImplementationOnce(() => { capturedIds.push(mock.id); });
  reloadedPage.track('screen_viewed', { ready_ms: 1 });
  await reloadedPage.startUsage(unnamed);
  expect(mock.reset).toHaveBeenCalledTimes(1);
  expect(mock.identify).not.toHaveBeenCalled();
  expect(mock.reset.mock.invocationCallOrder[0]).toBeLessThan(mock.capture.mock.invocationCallOrder[0]!);
  expect(capturedIds).toEqual(['fresh-anonymous-device']);
  expect(mock.capture).toHaveBeenCalledExactlyOnceWith('screen_viewed', { ready_ms: 1, app_version: 'abcdef0', standalone: false });
  expect(mock.id).not.toBe(storedId);

  mock.capture.mockImplementationOnce(() => { capturedIds.push(mock.id); });
  reloadedPage.track('screen_viewed', {});
  expect(capturedIds).toEqual(['fresh-anonymous-device', 'fresh-anonymous-device']);
  expect(fetch).not.toHaveBeenCalled();
});
it('A2: track rejects private strings in every declared string/list property and smuggled keys', async () => {
  const client = await import('../../src/lib/usage/client');
  await client.startUsage('Invented Member One');
  for (const name of Object.keys(VALID)) {
    for (const [key, value] of Object.entries(validProps(name))) {
      if (typeof value !== 'string' && !Array.isArray(value)) continue;
      for (const privateValue of PRIVATE_STRINGS) {
        mock.capture.mockClear();
        client.track(name as EventName, { [key]: Array.isArray(value) ? [privateValue] : privateValue, amount: 12345, $set: { name: privateValue }, $ip: privateValue, distinct_id: privateValue });
        expect(mock.capture).toHaveBeenCalledExactlyOnceWith(name, { app_version: 'abcdef0', standalone: false });
        expect(JSON.stringify(mock.capture.mock.calls)).not.toContain(privateValue);
      }
    }
  }
  mock.capture.mockClear();
  client.track('$pageview' as EventName, {});
  expect(mock.capture).not.toHaveBeenCalled();
});
it('adds build version and detects home-screen modes without accepting caller overrides', async () => {
  const client = await import('../../src/lib/usage/client');
  await client.startUsage('Invented Member One');
  for (const [media, ios, expected] of [[true, false, true], [false, true, true], [false, false, false]] as const) {
    vi.stubGlobal('window', { matchMedia: () => ({ matches: media }), navigator: { standalone: ios } });
    client.track('sort_chosen', { sort: 'kategorie', app_version: 'private', standalone: !expected });
    expect(mock.capture).toHaveBeenLastCalledWith('sort_chosen', { sort: 'kategorie', app_version: 'abcdef0', standalone: expected });
  }
});
