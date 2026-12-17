/** Expectations are the round-2 brief's allowlist, not URL parser normalization. No I/O. */
import { expect, it } from 'vitest';
import { isAllowedPushEndpoint, parseOrigin } from '../../supabase/functions/_shared/notify/hosts.ts';

it.each([
  'https://web.push.apple.com/token',
  'https://a.b.push.apple.com/token?key=invented',
  'https://web.push.apple.com:443/token',
  'https://WEB.PUSH.APPLE.COM/token',
])('allowlist accepts Apple subdomain on https default port: %s', endpoint => {
  expect(isAllowedPushEndpoint(endpoint)).toBe(true);
});

it.each([
  'https://push.apple.com/token',
  'http://web.push.apple.com/token',
  'https://web.push.apple.com:444/token',
  'https://push.apple.com.evil.invalid/token',
  'https://evilpush.apple.com/token',
  'https://web.push.apple.com.evil.invalid/token',
  'https://web.push.apple.com./token',
  'https://.push.apple.com/token',
  'https://a..push.apple.com/token',
  'https://-a.push.apple.com/token',
  'https://a-.push.apple.com/token',
  'https://a_b.push.apple.com/token',
  'https://u:p@web.push.apple.com/token',
  'https://u@web.push.apple.com/token',
  'https://web.push.apple.com@evil.invalid/token',
  'http://127.0.0.1:54999/token',
  'http://169.254.169.254/latest/meta-data',
  'https://fcm.googleapis.com/token',
  'ftp://web.push.apple.com/token',
  'file:///tmp/token',
  '//web.push.apple.com/token',
  'not a URL',
  '',
])('allowlist refuses non-service/malformed URL: %s', endpoint => {
  expect(isAllowedPushEndpoint(endpoint)).toBe(false);
});

it.each([
  ' https://web.push.apple.com/token',
  'https://web.push.apple.com/token ',
  'https://web.\tpush.apple.com/token',
  'https://web.push.apple.com/to\nken',
  'https://web.push.apple.com/to\rken',
  'https://web.push.apple.com/two tokens',
  'http://127.0.0.1:54999/to\tken',
])('allowlist refuses whitespace anywhere, also for extras: %j', endpoint => {
  expect(isAllowedPushEndpoint(endpoint, ['http://127.0.0.1:54999'])).toBe(false);
});

it.each(['http://127.0.0.1:54999', 'https://example.invalid', 'http://[::1]:54999'])('extra bare origin is accepted exactly: %s', origin => {
  expect(parseOrigin(origin)).toBe(origin);
  expect(isAllowedPushEndpoint(`${origin}/token?x=1`, [origin])).toBe(true);
});

it.each([
  'http://localhost:54999/token',
  'http://127.0.0.1:54998/token',
  'https://127.0.0.1:54999/token',
  'http://sub.127.0.0.1:54999/token',
  'http://u:p@127.0.0.1:54999/token',
  'http://127.0.0.1:54999.evil.invalid/token',
])('extra origin cannot widen host, scheme, port or credentials: %s', endpoint => {
  expect(isAllowedPushEndpoint(endpoint, ['http://127.0.0.1:54999'])).toBe(false);
});

it.each([
  '', ' ', '*', '*.push.apple.com', 'example.invalid', '//example.invalid',
  'ftp://example.invalid', 'http://example.invalid/', 'http://example.invalid/path',
  'http://example.invalid?x=1', 'http://example.invalid#frag',
  'http://u:p@example.invalid', ' http://example.invalid', 'http://example.invalid\n',
])('non-origin extra is refused: %j', origin => {
  expect(parseOrigin(origin)).toBeNull();
  expect(isAllowedPushEndpoint('http://example.invalid/token', [origin])).toBe(false);
});
