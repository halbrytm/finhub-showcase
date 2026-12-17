import { createClient } from "@/lib/supabase/server";

// Opening a transaction's details clears its "new" for the viewing member (spec
// `2026-10-09-smooth-small-fixes.md` §4.6, decision S5, which amends job 2 S4: an explicit open is a
// deliberate act). The rule for "new" stays `_shared/seen/`; this only records one more row in
// `transaction_cleared`, the table that rule already reads.
//
// The insert is the ignore-duplicates form: supabase-js sends `Prefer: resolution=ignore-duplicates`
// with `on_conflict=user_id,transaction_id`, which PostgREST runs as `INSERT … ON CONFLICT DO NOTHING`.
// The merge form would be an `ON CONFLICT DO UPDATE`, and `authenticated` has no `update` grant on the
// table (migration 20261002100000, grant select, insert), so it would fail on every row the member
// had already cleared. `user_id` is forced to `auth.uid()` by `transaction_cleared_force_user_id`, and
// `transaction_cleared_insert_own` is the policy; the member's own session, never the service role.
//
// A failure never reaches the screen (AC22): it is logged with its code only, and the details render.
//
// The insert asks for the row back: PostgREST returns only a row it actually inserted (as in `swipe.ts`),
// so `true` says this open added the mark. The page needs that to know whether cached screens are now
// out of date (#116); anything else, a failure included, is `undefined`.

type Supabase = Awaited<ReturnType<typeof createClient>>;

export async function clearOnOpen(transactionId: string, supabase?: Supabase): Promise<true | undefined> {
  try {
    const client = supabase ?? (await createClient());
    const { data, error } = await client
      .from("transaction_cleared")
      .upsert(
        { transaction_id: transactionId },
        { onConflict: "user_id,transaction_id", ignoreDuplicates: true },
      )
      .select("transaction_id");
    if (error) console.error("transaction_cleared on open failed", error.code ?? "no code");
    else if (data.length > 0) return true;
  } catch {
    // The screen does not depend on the write, so not even a thrown error may stop it.
    console.error("transaction_cleared on open failed", "threw");
  }
}
