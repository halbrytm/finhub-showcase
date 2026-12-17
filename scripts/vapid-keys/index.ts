#!/usr/bin/env node
/**
 * #147 P1: generates the VAPID key pair for push notifications, once (spec
 * .ai/specs/2026-10-24-push-notifications.md §6, §10; brief .ai/review/push-p1-impl.md, "Keys").
 *
 * Usage: node scripts/vapid-keys/index.ts
 *
 * Writes the private key as a JWK (`kty` EC, `crv` P-256, `x`, `y`, `d`) to
 * `~/.config/finhub/vapid.json`, mode 0600, and REFUSES to overwrite an existing file: a new key
 * pair silences every subscription until each member turns notifications on again (spec §10).
 * Prints only the public key (base64url, the app's applicationServerKey) and the two commands the
 * owner runs to install the pair — the private key as a Supabase function secret, read from the
 * file by his shell, and the public key as the Vercel variable `NEXT_PUBLIC_VAPID_PUBLIC_KEY`.
 * The script runs neither command and never prints the private key.
 *
 * FINHUB_VAPID_DIR overrides the directory (`~/.config/finhub` by default). Every test and
 * demonstration must set it to a throwaway directory.
 *
 * The secret's name, VAPID_PRIVATE_JWK, is chosen here (P1); the sender that reads it is P3/P4.
 */
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { base64UrlEncode } from "../../supabase/functions/_shared/notify/webpush.ts";

const VAPID_FILE_NAME = "vapid.json";
const VAPID_DIR_ENV = "FINHUB_VAPID_DIR";
const VAPID_SECRET_NAME = "VAPID_PRIVATE_JWK";
const PUBLIC_KEY_ENV = "NEXT_PUBLIC_VAPID_PUBLIC_KEY";

class KeyRefusal extends Error {}

/** The directory holding vapid.json: FINHUB_VAPID_DIR, else ~/.config/finhub. A blank override is refused. */
function vapidDirectory(env: NodeJS.ProcessEnv = process.env): string {
  const override = env[VAPID_DIR_ENV];
  if (override === undefined) return join(homedir(), ".config", "finhub");
  if (override.trim() === "") throw new KeyRefusal(`${VAPID_DIR_ENV} jest ustawione, ale puste.`);
  return resolve(override);
}

function shellQuote(text: string): string {
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

async function main(): Promise<void> {
  if (process.argv.length > 2) throw new KeyRefusal("Użycie: node scripts/vapid-keys/index.ts (bez argumentów)");
  const directory = vapidDirectory();
  const path = join(directory, VAPID_FILE_NAME);
  if (existsSync(path)) {
    throw new KeyRefusal(
      `Plik ${path} już istnieje. Nie nadpisuję go: nowy klucz unieważniłby każdą subskrypcję powiadomień.`,
    );
  }

  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const publicKey = base64UrlEncode(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)));
  const stored = { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d };

  mkdirSync(directory, { recursive: true, mode: 0o700 });
  try {
    // `wx`: fails if the file appeared since the check above, so nothing is ever overwritten.
    writeFileSync(path, `${JSON.stringify(stored)}\n`, { flag: "wx", mode: 0o600 });
  } catch {
    throw new KeyRefusal(`Nie udało się utworzyć ${path} (plik istnieje albo katalog jest niedostępny). Nic nie zapisano.`);
  }
  chmodSync(path, 0o600);

  console.log(`Zapisano klucz prywatny VAPID: ${path} (tryb 0600). Nie pokazuję go.`);
  console.log("");
  console.log(`Klucz publiczny VAPID: ${publicKey}`);
  console.log("");
  console.log("Uruchom samodzielnie w Terminalu (skrypt ich nie uruchamia):");
  console.log("");
  console.log("1. Klucz prywatny jako sekret funkcji Supabase (produkcja):");
  console.log(`   npx supabase secrets set ${VAPID_SECRET_NAME}="$(cat ${shellQuote(path)})"`);
  console.log("");
  console.log("2. Klucz publiczny jako zmienna środowiskowa aplikacji w Vercel (Production):");
  console.log(`   printf '%s' ${shellQuote(publicKey)} | npx vercel env add ${PUBLIC_KEY_ENV} production`);
}

main().catch((error: unknown) => {
  console.error(error instanceof KeyRefusal ? error.message : "Generowanie klucza przerwane; szczegóły błędu ukryto.");
  process.exitCode = 1;
});
