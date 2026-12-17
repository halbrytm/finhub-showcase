"use server";

import { requireMember } from "@/lib/auth/session";
import { purgeClientCache } from "@/lib/cache/purge";

// #116: two writes happen while a screen is rendered, not in a Server Action, so neither purges by itself:
// opening a new transaction's details clears its „new" (`lib/seen/clear-on-open.ts`), and Home's
// `open_app()` may move the member's baseline. `revalidatePath` cannot run during a render, so the client
// asks for the purge after it (`seen-purge.tsx`), and only when the render changed what a cached screen shows.

/** Writes nothing: it drops the client's cached screens. */
export async function purgeAfterSeenChange(): Promise<void> {
  await requireMember();
  purgeClientCache();
}
