import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { NextRequest } from 'next/server';
import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server';
import { relayTarget } from '../../supabase/functions/_shared/usage/relay.ts';
import { GET, POST } from '../../src/app/ingest/[...path]/route';

vi.mock('../../src/lib/supabase/proxy', () => ({ refreshSession: vi.fn(() => { throw new Error('Session must not be read'); }) }));
const upstream = vi.fn<typeof fetch>();
beforeEach(() => {
  vi.stubGlobal('fetch', upstream);
  upstream.mockReset();
  upstream.mockResolvedValue(new Response('invented response', { headers: { 'Content-Type': 'text/plain', 'Set-Cookie': 'invented=private', 'Location': 'https://evil.example.invalid', 'Content-Length': '999', 'Content-Encoding': 'gzip', 'Cache-Control': 'public, max-age=900', 'X-Private': 'private' } }));
});
afterEach(() => vi.unstubAllGlobals());
it('A7: POST preserves bytes but only allowlisted headers cross, and response is no-store', async () => {
  const request = new Request('https://finhub.example.invalid/ingest/e/?ip=0', { method: 'POST', body: new Uint8Array([0, 255, 12, 34]), headers: { 'CoOkIe': 'invented=session', 'AUTHORIZATION': 'Bearer invented', 'X-Forwarded-For': '192.0.2.1', 'X-Forwarded-Host': 'private', 'X-Real-IP': '192.0.2.2', 'Forwarded': 'for=192.0.2.3', 'Referer': 'https://private.invalid/transakcje/private', 'Origin': 'https://private.invalid', 'Content-Type': 'application/octet-stream', 'Content-Encoding': 'gzip', 'Accept': '*/*', 'X-Custom': 'private' } });
  const response = await POST(request as NextRequest);
  expect(upstream).toHaveBeenCalledTimes(1);
  const [url, options] = upstream.mock.calls[0]!;
  expect(url).toBe('https://eu.i.posthog.com/e/?ip=0');
  expect(Object.fromEntries(new Headers(options?.headers))).toEqual({ 'content-type': 'application/octet-stream', 'content-encoding': 'gzip', accept: '*/*' });
  expect([...new Uint8Array(options?.body as ArrayBuffer)]).toEqual([0, 255, 12, 34]);
  expect(options).toMatchObject({ method: 'POST', cache: 'no-store', redirect: 'manual' });
  expect(Object.fromEntries(response.headers)).toEqual({ 'content-type': 'text/plain', 'cache-control': 'no-store' });
  expect(await response.text()).toBe('invented response');
});
it('A7: GET and asset paths use the right fixed EU hosts, retaining query and slash', async () => {
  for (const [path, host] of [['e/', 'eu.i.posthog.com'], ['flags/', 'eu.i.posthog.com'], ['static/test.js', 'eu-assets.i.posthog.com'], ['array/test.js', 'eu-assets.i.posthog.com']] as const) {
    upstream.mockResolvedValueOnce(new Response('asset'));
    const response = await GET(new Request(`https://finhub.example.invalid/ingest/${path}?v=1`) as NextRequest);
    expect(upstream).toHaveBeenLastCalledWith(`https://${host}/${path}?v=1`, expect.objectContaining({ method: 'GET', body: undefined }));
    expect(response.headers.get('cache-control')).toBe('no-store');
  }
});
it('A7: traversal and apparent absolute URLs cannot escape the two EU origins', async () => {
  for (const path of ['/ingest//evil.example/x', '/ingest/%2e%2e/x', '/ingest/https://evil.example', '/ingest/../', '/ingest/..%2f..%2fexample', '/ingest/%5c%5cevil.example/x']) {
    upstream.mockClear();
    upstream.mockResolvedValueOnce(new Response('ok'));
    const response = await GET(new Request(`https://finhub.example.invalid${path}`) as NextRequest);
    if (upstream.mock.calls.length) expect(['https://eu.i.posthog.com', 'https://eu-assets.i.posthog.com']).toContain(new URL(String(upstream.mock.calls[0]![0])).origin);
    else expect(response.status).toBe(404);
    expect(response.headers.get('cache-control')).toBe('no-store');
  }
  for (const value of ['bad url', 'https://finhub.example.invalid/not-ingest/e', 'https://finhub.example.invalid/ingest-other/e']) expect(relayTarget(value)).toBeNull();
});
it('A7: bad paths and upstream failures are noncached errors, redirects are never followed', async () => {
  const missing = await GET(new Request('https://finhub.example.invalid/not-ingest/e') as NextRequest);
  expect(missing.status).toBe(404);
  expect(upstream).not.toHaveBeenCalled();
  upstream.mockRejectedValueOnce(new Error('offline'));
  const failed = await GET(new Request('https://finhub.example.invalid/ingest/e/') as NextRequest);
  expect(failed.status).toBe(502);
  expect(failed.headers.get('cache-control')).toBe('no-store');
  upstream.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: 'https://evil.example.invalid', 'set-cookie': 'private=1' } }));
  const redirect = await GET(new Request('https://finhub.example.invalid/ingest/e/') as NextRequest);
  expect(redirect.status).toBe(302);
  expect(redirect.headers.get('location')).toBeNull();
  expect(redirect.headers.get('set-cookie')).toBeNull();
});
it('A7: real Next matcher excludes ingest but still protects adjacent app routes', async () => {
  const { config } = await import('../../src/proxy');
  for (const url of ['/ingest', '/ingest/', '/ingest/e/', '/ingest/static/test.js']) expect(unstable_doesMiddlewareMatch({ config, url })).toBe(false);
  for (const url of ['/', '/transakcje', '/ingest-other', '/ingestion', '/miesiac']) expect(unstable_doesMiddlewareMatch({ config, url })).toBe(true);
});
