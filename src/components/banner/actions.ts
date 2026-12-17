"use server";

import { purgeClientCache } from "@/lib/cache/purge";
import { CONSENT_LEVELS, type ConsentLevel } from "@shared/health/consentLevel.ts";
import { requireMember } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";

// Dismissing a consent banner (spec §4.2, §6). A Server Action is a public POST endpoint, so it
// checks the session itself and treats its input as untrusted; the database decides the rest
// (`dismiss_banner` runs `security invoker` under the member's session and RLS, and its table
// check refuses a key that is not `consent:{uuid}`).

export type DismissOutcome = { ok: true } | { ok: false; error: string };

const FAILED = "Nie udało się ukryć komunikatu. Spróbuj ponownie.";

/** `{bannerKey, level}`: the banner's key and the level it was showing. Refreshes Home on success. */
export async function dismissBanner(input: unknown): Promise<DismissOutcome> {
  await requireMember();
  const { bannerKey, level } = (input ?? {}) as { bannerKey?: unknown; level?: unknown };
  if (
    typeof bannerKey !== "string" ||
    typeof level !== "string" ||
    !(CONSENT_LEVELS as readonly string[]).includes(level)
  ) {
    return { ok: false, error: FAILED };
  }
  const supabase = await createClient();
  const { error } = await supabase.rpc("dismiss_banner", {
    p_banner_key: bannerKey,
    p_level: level as ConsentLevel,
  });
  if (error) return { ok: false, error: FAILED };
  purgeClientCache();
  return { ok: true };
}
