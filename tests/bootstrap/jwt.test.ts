/**
 * The application JWT the bootstrap signs before it may call Enable Banking
 * at all (§7.0). No acceptance criterion names it, so nothing here is a
 * verdict on AC32, AC36 or AC43 — but every one of those depends on the call
 * being made, and a signature that does not verify fails all three at once,
 * silently, as an opaque 401 from a third party.
 *
 * The key pair is generated inside this test process and never leaves it. The
 * real application key lives in ~/.config/finhub/ and is never read here.
 */
import { describe, expect, it } from "vitest";

import { signApplicationJwt } from "../../supabase/functions/_shared/eb/jwt.ts";
import { testKeyPair } from "./support.ts";

const APP_ID = "test-app-id-jwt-0000";

function decodeSegment(segment: string): Record<string, unknown> {
  const padded = segment.replace(/-/g, "+").replace(/_/g, "/");
  return JSON.parse(Buffer.from(padded, "base64").toString("utf8")) as Record<string, unknown>;
}

async function importVerifier(): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "spki",
    testKeyPair().publicKeyDer,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
}

async function verify(token: string): Promise<boolean> {
  const [header, claims, signature] = token.split(".");
  if (!header || !claims || !signature) throw new Error("not a three-part JWT");
  const signingInput = new TextEncoder().encode(`${header}.${claims}`);
  const signatureBytes = Buffer.from(
    signature.replace(/-/g, "+").replace(/_/g, "/"),
    "base64",
  );
  return crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    await importVerifier(),
    signatureBytes,
    signingInput,
  );
}

describe("the application JWT", () => {
  const now = new Date("2026-09-19T10:30:00.000Z");

  it("carries the header Enable Banking expects, with the application id as kid", async () => {
    const token = await signApplicationJwt(APP_ID, testKeyPair().privateKeyPem, now);

    const [header] = token.split(".");
    expect(header).toBeTruthy();
    expect(decodeSegment(header as string)).toEqual({
      typ: "JWT",
      alg: "RS256",
      kid: APP_ID,
    });
  });

  it("carries the issuer, the audience, and an hour between iat and exp, in seconds", async () => {
    const token = await signApplicationJwt(APP_ID, testKeyPair().privateKeyPem, now);

    const claims = decodeSegment(token.split(".")[1] as string);
    expect(claims["iss"]).toBe("enablebanking.com");
    expect(claims["aud"]).toBe("api.enablebanking.com");

    const iat = claims["iat"] as number;
    const exp = claims["exp"] as number;
    // Seconds, not milliseconds: 2026-09-19T10:30:00Z is 1789...e9 in seconds
    // and 1.78e12 in milliseconds. A JWT in milliseconds is an hour of life
    // that reads as 50 000 years and is rejected by the far end.
    expect(iat).toBe(Math.floor(now.getTime() / 1000));
    expect(iat).toBeLessThan(1e11);
    expect(exp - iat).toBe(3600);
  });

  it("produces a signature that verifies against the public half of the key", async () => {
    const token = await signApplicationJwt(APP_ID, testKeyPair().privateKeyPem, now);

    expect(await verify(token)).toBe(true);
  });

  it("produces a signature that fails when the claims are tampered with", async () => {
    const token = await signApplicationJwt(APP_ID, testKeyPair().privateKeyPem, now);
    const [header, , signature] = token.split(".");
    const forged = Buffer.from(
      JSON.stringify({
        iss: "enablebanking.com",
        aud: "api.enablebanking.com",
        iat: 0,
        exp: 99_999_999_999,
      }),
      "utf8",
    )
      .toString("base64url");

    expect(await verify(`${header}.${forged}.${signature}`)).toBe(false);
  });

  it("is base64url, with no padding and no characters that need escaping in a header", async () => {
    const token = await signApplicationJwt(APP_ID, testKeyPair().privateKeyPem, now);

    expect(token.split(".")).toHaveLength(3);
    expect(token).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  });

  it("moves with the clock it is given rather than reading the wall clock", async () => {
    const later = new Date(now.getTime() + 7200_000);
    const first = decodeSegment(
      (await signApplicationJwt(APP_ID, testKeyPair().privateKeyPem, now)).split(".")[1] as string,
    );
    const second = decodeSegment(
      (await signApplicationJwt(APP_ID, testKeyPair().privateKeyPem, later)).split(".")[1] as string,
    );

    expect((second["iat"] as number) - (first["iat"] as number)).toBe(7200);
  });

  it("refuses a PEM that is not a key rather than signing with something arbitrary", async () => {
    await expect(
      signApplicationJwt(APP_ID, "-----BEGIN PRIVATE KEY-----\nbm90IGEga2V5\n-----END PRIVATE KEY-----", now),
    ).rejects.toThrow();
  });
});
