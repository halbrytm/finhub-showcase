import { readMemberNames } from "@/lib/comments/read";
import { createClient } from "@/lib/supabase/server";

// Who the usage events are from (#120; `.ai/design/usage-events.md` §0 "Person"): the signed-in
// member's profile name (`member_profiles.display_name`, read as comment authors are), never the
// email and never the user's uuid.

/** The caller's profile name, trimmed; `null` when the build has no PostHog key (nothing would be
 * sent, so nothing is read), when the member has no profile name, or when the read fails — usage
 * events never break a screen. */
export async function usagePerson(): Promise<string | null> {
  if (!process.env.NEXT_PUBLIC_POSTHOG_KEY) return null;
  try {
    const { names, callerId } = await readMemberNames(await createClient());
    const name = callerId === null ? undefined : names.get(callerId)?.trim();
    return name || null;
  } catch {
    return null;
  }
}
