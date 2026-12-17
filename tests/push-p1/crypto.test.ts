import { createPublicKey, verify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { encryptPayload, vapidAuthorization, buildPushRequest, importVapidPrivateJwk } from '../../supabase/functions/_shared/notify/webpush.ts';
import { buildNotificationPayload } from '../../supabase/functions/_shared/notify/payload.ts';
import { classifyPushResponse, shouldDeleteSubscription } from '../../supabase/functions/_shared/notify/outcome.ts';
import { authSecret, decrypt, receiverPublic, vector } from './decrypt.ts';

// There is no fixed-input seam. Validate this independent receiver with the published vector,
// then use the same receiver and RFC receiver key to check the product's random sender output.
describe('RFC 8291 independent interoperability', () => {
  it('Appendix A / §5 published ciphertext decrypts to the published plaintext', () => {
    expect(decrypt(Buffer.from(vector, 'base64url')).toString()).toBe('When I grow up, I want to be a watermelon');
  });
  for (const size of [1, 1024, 3993]) it(`independently decrypts ${size} B; wire fits 4096 B`, async () => {
    const payload = new Uint8Array(size).map((_, i) => i % 251);
    const body = await encryptPayload(payload, receiverPublic, authSecret);
    expect(decrypt(body)).toEqual(Buffer.from(payload));
    expect(body.length).toBe(size + 103);
    expect(body.length).toBeLessThanOrEqual(4096);
    expect(Buffer.from(body).readUInt32BE(16)).toBe(4096);
  });
  it('uses a fresh salt AND sender ECDH key for every message', async () => {
    const bodies = await Promise.all(Array.from({ length: 8 }, () => encryptPayload(new Uint8Array([1]), receiverPublic, authSecret)));
    for (const [a, z] of [[0, 16], [21, 86]]) expect(new Set(bodies.map(b => Buffer.from(b.subarray(a, z)).toString('hex'))).size).toBe(8);
  });
  it('refuses over-limit input and malformed/off-curve keys; authenticates ciphertext', async () => {
    await expect(encryptPayload(new Uint8Array(3994), receiverPublic, authSecret)).rejects.toThrow();
    for (const key of ['', 'not-a-key', Buffer.alloc(65, 4).toString('base64url')])
      await expect(encryptPayload(new Uint8Array([1]), key, authSecret)).rejects.toThrow();
    await expect(encryptPayload(new Uint8Array([1]), receiverPublic, 'AA')).rejects.toThrow();
    const body = await encryptPayload(new Uint8Array([1]), receiverPublic, authSecret);
    body[90] = body[90]! ^ 1;
    expect(() => decrypt(body)).toThrow();
  });
});

it('RFC 8292 VAPID: independent ES256 verification, origin aud, 12h exp, mailto sub and k', async () => {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const vapid = await importVapidPrivateJwk(await crypto.subtle.exportKey('jwk', pair.privateKey));
  const now = new Date('2030-01-01T12:34:56.789Z');
  const header = await vapidAuthorization('https://push.example.invalid:8443/device/opaque?x=1', vapid.privateKey, vapid.publicKey, 'mailto:test@example.invalid', now);
  const match = /^vapid t=([^,]+), k=(.+)$/.exec(header)!;
  const [h, p, signature] = match[1]!.split('.');
  expect(JSON.parse(Buffer.from(h!, 'base64url').toString())).toEqual({ typ: 'JWT', alg: 'ES256' });
  const claims = JSON.parse(Buffer.from(p!, 'base64url').toString());
  expect(claims).toEqual({ aud: 'https://push.example.invalid:8443', exp: Math.floor(now.getTime() / 1000) + 43200, sub: 'mailto:test@example.invalid' });
  expect(claims.exp - now.getTime() / 1000).toBeLessThanOrEqual(86400);
  const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  expect(verify('sha256', Buffer.from(`${h}.${p}`), { key: createPublicKey({ key: { ...jwk }, format: 'jwk' }), dsaEncoding: 'ieee-p1363' }, Buffer.from(signature!, 'base64url'))).toBe(true);
  expect(Buffer.from(match[2]!, 'base64url')).toEqual(Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url')]));
  const request = await buildPushRequest({ subscription: { endpoint: 'https://push.example.invalid/a%2Fb', p256dh: receiverPublic, auth: authSecret }, payload: buildNotificationPayload('TEST · wiadomość', '/miesiac'), vapid, subject: 'mailto:test@example.invalid', now, ttlSeconds: 3600, urgency: 'normal' });
  expect(request.method).toBe('POST');
  expect(request.url).toBe('https://push.example.invalid/a%2Fb');
  expect(request.headers).toMatchObject({ 'Content-Encoding': 'aes128gcm', TTL: '3600', Urgency: 'normal' });
  expect(JSON.parse(decrypt(request.body).toString())).toEqual({ title: 'FinHub', body: 'TEST · wiadomość', path: '/miesiac' });
  await expect(vapidAuthorization('https://push.example.invalid', vapid.privateKey, vapid.publicKey, 'https://example.invalid', now)).rejects.toThrow();
});

it('payload is visible Polish JSON, relative path, and byte-limited (including UTF-8)', () => {
  for (const body of ['', ' \n', 'ą'.repeat(2000)]) expect(() => buildNotificationPayload(body, '/')).toThrow();
  for (const path of ['//evil.invalid', 'https://evil.invalid', '/\\evil', '/x y']) expect(() => buildNotificationPayload('TEST', path)).toThrow();
  expect(JSON.parse(Buffer.from(buildNotificationPayload('TEST', '/transakcje?bez=1')).toString())).toEqual({ title: 'FinHub', body: 'TEST', path: '/transakcje?bez=1' });
});
it('all response classes: only 404/410 are destructive; no retries implied', () => {
  for (const [status, outcome] of [[201, 'sent'], [202, 'sent'], [404, 'gone'], [410, 'gone'], [413, 'too_large'], [429, 'temporary'], [500, 'temporary'], [599, 'temporary'], [200, 'failed'], [302, 'failed'], [401, 'failed']] as const) {
    expect(classifyPushResponse(status)).toBe(outcome);
    expect(shouldDeleteSubscription(outcome)).toBe(status === 404 || status === 410);
  }
});
