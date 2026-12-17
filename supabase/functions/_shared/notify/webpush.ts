/**
 * Web Push message encryption and VAPID authorisation (#147 P1, spec
 * .ai/specs/2026-10-24-push-notifications.md §6, §7; brief .ai/review/push-p1-impl.md).
 *
 * No library (/cto, 2026-10-24, after the step-0 spike in .ai/review/push-p1-spike.md): RFC 8291
 * (message encryption, `aes128gcm` content coding of RFC 8188) and RFC 8292 (VAPID, an ES256 JWT)
 * on Web Crypto only, so one copy runs unchanged in Deno (the sync Edge Function, P3/P4) and in
 * Node (the owner's test send and Vitest). Started from the spike's `ownEncrypt` /
 * `ownVapidHeader`; the decryptor is a test concern and is not here.
 *
 * Dependency-free with no I/O (AGENTS.md, Conventions): keys, the payload and the clock come in as
 * arguments; nothing is read, fetched or logged. No key material is ever put in an error message.
 */

const encoder = new TextEncoder();

/** RFC 8188 record size this module writes. The whole message is one record. */
export const RECORD_SIZE = 4096;

/** salt (16) + rs (4) + idlen (1) + keyid: the sender's uncompressed P-256 point (65). */
const HEADER_BYTES = 16 + 4 + 1 + 65;

/** AES-GCM's authentication tag. */
const TAG_BYTES = 16;

/**
 * The largest body a push service must accept is 4096 octets (RFC 8030 §7.2), so the encrypted
 * request body is capped there. With the 86-octet header, the 16-octet tag and the one-octet
 * last-record delimiter, that leaves 3993 octets of payload (RFC 8291 §4). This is the
 * "Payload ≤ 4 KB" of spec §7, measured on the wire: a larger payload is refused, never split.
 */
export const MAX_BODY_BYTES = 4096;
export const MAX_PAYLOAD_BYTES = MAX_BODY_BYTES - HEADER_BYTES - TAG_BYTES - 1;

/** VAPID JWT lifetime (brief: `exp` = now + 12 h; RFC 8292 §2 allows at most 24 h). */
export const VAPID_LIFETIME_SECONDS = 12 * 3600;

/** RFC 8030 §5.3 urgency values. */
export const URGENCIES = ["very-low", "low", "normal", "high"] as const;
export type Urgency = (typeof URGENCIES)[number];

/** Refused input. The message names the field, never a key or payload value. */
export class WebPushInputError extends Error {}

function refuse(message: string): never {
  throw new WebPushInputError(message);
}

// ---------------------------------------------------------------------------
// base64url (RFC 4648 §5), unpadded on output; padding tolerated on input
// ---------------------------------------------------------------------------

export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Decodes base64url, or returns null for anything that is not base64url (empty included). */
export function base64UrlDecode(text: string): Uint8Array<ArrayBuffer> | null {
  const unpadded = text.replace(/={1,2}$/, "");
  if (unpadded.length === 0 || unpadded.length % 4 === 1 || !/^[A-Za-z0-9_-]+$/.test(unpadded)) return null;
  const base64 = unpadded.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((unpadded.length + 3) % 4);
  let binary: string;
  try {
    binary = atob(base64);
  } catch {
    return null;
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

async function hkdf(
  salt: Uint8Array<ArrayBuffer>,
  ikm: Uint8Array<ArrayBuffer>,
  info: Uint8Array<ArrayBuffer>,
  length: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, length * 8));
}

/** A subscription's `p256dh`: an uncompressed P-256 point, 65 octets starting 0x04. */
function decodeP256dh(p256dh: string): Uint8Array<ArrayBuffer> {
  const bytes = base64UrlDecode(p256dh);
  if (bytes === null || bytes.length !== 65 || bytes[0] !== 0x04) {
    refuse("p256dh must be a base64url uncompressed P-256 public key (65 octets)");
  }
  return bytes;
}

/** A subscription's `auth` secret: 16 octets (RFC 8291 §3.2). */
function decodeAuth(auth: string): Uint8Array<ArrayBuffer> {
  const bytes = base64UrlDecode(auth);
  if (bytes === null || bytes.length !== 16) refuse("auth must be a base64url 16-octet secret");
  return bytes;
}

// ---------------------------------------------------------------------------
// RFC 8291 encryption
// ---------------------------------------------------------------------------

/**
 * Encrypts `payload` for one subscription as a single `aes128gcm` record (rs 4096).
 *
 * A fresh ECDH key pair and a fresh 16-octet salt are generated for every call, so no two messages
 * share a content-encryption key. Refuses a payload over {@link MAX_PAYLOAD_BYTES} and keys of the
 * wrong shape. Returns the request body: header (salt, rs, idlen, the sender's public key) then
 * the ciphertext.
 */
export async function encryptPayload(
  payload: Uint8Array,
  p256dh: string,
  auth: string,
): Promise<Uint8Array<ArrayBuffer>> {
  if (payload.length > MAX_PAYLOAD_BYTES) {
    refuse(`payload is ${payload.length} octets; the limit is ${MAX_PAYLOAD_BYTES}`);
  }
  const uaPublic = decodeP256dh(p256dh);
  const authSecret = decodeAuth(auth);

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const local = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ])) as CryptoKeyPair;
  const asPublic = new Uint8Array(await crypto.subtle.exportKey("raw", local.publicKey));

  let uaKey: CryptoKey;
  try {
    uaKey = await crypto.subtle.importKey("raw", uaPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  } catch {
    refuse("p256dh is not a point on P-256");
  }
  const shared = new Uint8Array(
    await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, local.privateKey, 256),
  );

  // RFC 8291 §3.3-§3.4: IKM from the auth secret and the ECDH secret, then RFC 8188's CEK and nonce.
  const ikm = await hkdf(authSecret, shared, concat(encoder.encode("WebPush: info\0"), uaPublic, asPublic), 32);
  const cek = await hkdf(salt, ikm, encoder.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, encoder.encode("Content-Encoding: nonce\0"), 12);

  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  // One record, so it is the last: the plaintext is followed by the 0x02 delimiter and no padding.
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, concat(payload, new Uint8Array([2]))),
  );
  if (ciphertext.length > RECORD_SIZE) refuse("payload does not fit in one record");

  const header = new Uint8Array(HEADER_BYTES - asPublic.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, RECORD_SIZE);
  header[20] = asPublic.length;
  return concat(header, asPublic, ciphertext);
}

// ---------------------------------------------------------------------------
// RFC 8292 VAPID
// ---------------------------------------------------------------------------

/** The VAPID key pair as the sender holds it: the private key for signing, the public key for `k=`. */
export interface VapidKeys {
  privateKey: CryptoKey;
  /** The uncompressed P-256 public key, base64url (65 octets): the app's applicationServerKey. */
  publicKey: string;
}

/**
 * Imports the VAPID private key from its JWK (`kty` EC, `crv` P-256, `d`, `x`, `y`), the form
 * `scripts/vapid-keys/` writes, and derives the public key from `x` and `y`. Refuses anything else.
 */
export async function importVapidPrivateJwk(jwk: unknown): Promise<VapidKeys> {
  if (typeof jwk !== "object" || jwk === null) refuse("the VAPID key must be a JWK object");
  const { kty, crv, d, x, y } = jwk as Record<string, unknown>;
  if (kty !== "EC" || crv !== "P-256") refuse("the VAPID key must be an EC P-256 JWK");
  const xBytes = typeof x === "string" ? base64UrlDecode(x) : null;
  const yBytes = typeof y === "string" ? base64UrlDecode(y) : null;
  const dBytes = typeof d === "string" ? base64UrlDecode(d) : null;
  if (xBytes?.length !== 32 || yBytes?.length !== 32 || dBytes?.length !== 32) {
    refuse("the VAPID JWK must carry 32-octet d, x and y");
  }
  let privateKey: CryptoKey;
  try {
    privateKey = await crypto.subtle.importKey(
      "jwk",
      { kty: "EC", crv: "P-256", d: d as string, x: x as string, y: y as string },
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign"],
    );
  } catch {
    refuse("the VAPID JWK is not a valid P-256 private key");
  }
  return { privateKey, publicKey: base64UrlEncode(concat(new Uint8Array([0x04]), xBytes, yBytes)) };
}

/** The endpoint as a URL, refusing anything that is not an absolute http(s) URL. */
function parseEndpoint(endpoint: string): URL {
  if (endpoint !== endpoint.trim()) refuse("endpoint must not carry surrounding whitespace");
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    refuse("endpoint is not a URL");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") refuse("endpoint must be an http(s) URL");
  return url;
}

/** A VAPID contact: a `mailto:` URI with something after the scheme (brief: `sub` = a mailto: contact). */
function requireMailtoSubject(subject: string): void {
  if (!/^mailto:\S+$/.test(subject)) refuse("the VAPID subject must be a mailto: contact");
}

/**
 * The `Authorization` header for one push request (RFC 8292 §3): `vapid t=<JWT>, k=<public key>`.
 *
 * The JWT is ES256 (`{"typ":"JWT","alg":"ES256"}`) with `aud` = the endpoint's origin, `exp` =
 * `now` + 12 h (whole seconds) and `sub` = the `mailto:` contact. The clock is a parameter.
 */
export async function vapidAuthorization(
  endpoint: string,
  privateKey: CryptoKey,
  publicKeyB64u: string,
  subject: string,
  now: Date,
): Promise<string> {
  const audience = parseEndpoint(endpoint).origin;
  requireMailtoSubject(subject);
  const publicBytes = base64UrlDecode(publicKeyB64u);
  if (publicBytes === null || publicBytes.length !== 65 || publicBytes[0] !== 0x04) {
    refuse("the VAPID public key must be a base64url uncompressed P-256 point");
  }
  const nowSeconds = Math.floor(now.getTime() / 1000);
  if (!Number.isSafeInteger(nowSeconds)) refuse("now must be a valid date");

  const header = base64UrlEncode(encoder.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = base64UrlEncode(
    encoder.encode(JSON.stringify({ aud: audience, exp: nowSeconds + VAPID_LIFETIME_SECONDS, sub: subject })),
  );
  // Web Crypto's ECDSA signature is the raw r || s (64 octets), which is JWS's ES256 encoding.
  const signature = new Uint8Array(
    await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, privateKey, encoder.encode(`${header}.${claims}`)),
  );
  return `vapid t=${header}.${claims}.${base64UrlEncode(signature)}, k=${publicKeyB64u}`;
}

// ---------------------------------------------------------------------------
// The request
// ---------------------------------------------------------------------------

/** A stored subscription, as `public.push_subscriptions` holds it. */
export interface PushTarget {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface PushRequestInput {
  subscription: PushTarget;
  /** The payload's bytes (see payload.ts). At most {@link MAX_PAYLOAD_BYTES}. */
  payload: Uint8Array;
  vapid: VapidKeys;
  /** The VAPID `sub` claim: a `mailto:` contact. */
  subject: string;
  /** RFC 8030 §5.2 TTL in seconds: a non-negative integer. */
  ttlSeconds: number;
  urgency: Urgency;
  now: Date;
}

/** Everything a caller needs to send one push with `fetch`, and nothing sent yet. */
export interface PushRequest {
  method: "POST";
  url: string;
  headers: Record<string, string>;
  body: Uint8Array<ArrayBuffer>;
}

/** Builds one encrypted, VAPID-signed push request. Pure: nothing is sent. */
export async function buildPushRequest(input: PushRequestInput): Promise<PushRequest> {
  const { subscription, payload, vapid, subject, ttlSeconds, urgency, now } = input;
  // Validated, then sent exactly as stored: URL normalisation must not alter the push service's path.
  parseEndpoint(subscription.endpoint);
  const url = subscription.endpoint;
  if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds < 0) refuse("ttlSeconds must be a non-negative integer");
  if (!(URGENCIES as readonly string[]).includes(urgency)) refuse("urgency must be one of RFC 8030's values");

  const body = await encryptPayload(payload, subscription.p256dh, subscription.auth);
  const authorization = await vapidAuthorization(url, vapid.privateKey, vapid.publicKey, subject, now);
  return {
    method: "POST",
    url,
    headers: {
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      TTL: String(ttlSeconds),
      Urgency: urgency,
      Authorization: authorization,
    },
    body,
  };
}
