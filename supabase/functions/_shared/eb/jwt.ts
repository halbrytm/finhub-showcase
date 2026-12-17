/**
 * Signs the Enable Banking application JWT.
 *
 * Shape verified against `spike/eb/eb.py:155-177`:
 *   header: {"typ":"JWT","alg":"RS256","kid":<application id>}
 *   claims: {"iss":"enablebanking.com","aud":"api.enablebanking.com","iat":<now>,"exp":<now+3600>}
 * signed RS256 (PKCS1v15 + SHA-256) with the application's PKCS#8 private key.
 *
 * Signed with Web Crypto (`crypto.subtle`), not `node:crypto` (decision D-A
 * for spec step 1.2): `RSASSA-PKCS1-v1_5` + `SHA-256` is exactly the spike's
 * PKCS1v15 + SHA-256 pairing, and Web Crypto is the one signing API that is
 * identical in both runtimes this module has to run in — Node under Vitest
 * today, Deno inside the sync Edge Function from step 1.4 onward. See
 * docs/decisions.md, 2026-09-18, "Domain logic lives in
 * supabase/functions/_shared/".
 *
 * No I/O: takes the app id and the PEM text as strings and the clock as a
 * parameter, so signing is deterministic and testable without a filesystem.
 */

const TOKEN_LIFETIME_SECONDS = 3600;

function base64UrlEncodeBytes(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlEncodeString(value: string): string {
  return base64UrlEncodeBytes(new TextEncoder().encode(value));
}

/** Decodes a PKCS#8 PEM ("-----BEGIN PRIVATE KEY-----") to the raw DER bytes `importKey` wants. */
function pemToPkcs8Der(pem: string): ArrayBuffer {
  const base64Body = pem
    .replace(/-----BEGIN [^-]+-----/, "")
    .replace(/-----END [^-]+-----/, "")
    .replace(/\s+/g, "");
  const binary = atob(base64Body);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

/**
 * Builds and signs the application JWT Enable Banking expects on every call,
 * as the `Authorization: Bearer <token>` header (`spike/eb/eb.py:544-549`).
 *
 * @param appId Enable Banking application id (`EB_APP_ID`). Never logged.
 * @param privateKeyPem The application's private key, PKCS#8 PEM text. Never logged.
 * @param now The clock to sign against — a parameter, not `Date.now()`, so this is testable.
 */
export async function signApplicationJwt(
  appId: string,
  privateKeyPem: string,
  now: Date,
): Promise<string> {
  const iat = Math.floor(now.getTime() / 1000);
  const header = { typ: "JWT", alg: "RS256", kid: appId };
  const claims = {
    iss: "enablebanking.com",
    aud: "api.enablebanking.com",
    iat,
    exp: iat + TOKEN_LIFETIME_SECONDS,
  };

  const signingInput =
    `${base64UrlEncodeString(JSON.stringify(header))}.` +
    `${base64UrlEncodeString(JSON.stringify(claims))}`;

  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToPkcs8Der(privateKeyPem),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );

  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(signingInput),
  );

  return `${signingInput}.${base64UrlEncodeBytes(new Uint8Array(signature))}`;
}
