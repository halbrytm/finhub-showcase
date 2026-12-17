# 2026-09-16 — Supabase free-plan pausing is real; the defence is a visible sync timestamp

**Verified.** Supabase's own documentation states: "We may pause applications on the Free Plan
that exhibit low activity in a 7-day period to save on server resources", and "Upgrade to Pro
to guarantee that we won't pause your project for inactivity."
(supabase.com/docs/guides/platform/going-into-prod)

**What the docs do not say** is what counts as activity. Community reports — not official, and
labelled as such — hold that API requests count, including Edge Function invocations, while
dashboard browsing does not, and that a paused project stops pg_cron altogether.

**Why that last part matters more than the pausing itself.** Our sync is pg_cron calling an
Edge Function every six hours, which should generate 28 invocations a week and keep the project
awake. But the failure mode has no floor: if the project ever does pause, pg_cron stops, and
nothing inside Supabase can restart it. It cannot recover on its own, and the symptom is data
that silently stops updating.

**Decision.** Three things, cheapest first:
1. **The main screen shows the timestamp of the last successful sync.** This is the real defence
   and it is independent of the cause — pausing, an expired consent, a bank outage, a bug. Stale
   data stops being invisible.
2. A health endpoint on Vercel that touches Postgres, pinged daily by a free external monitor.
   External on purpose: a keep-alive that lives inside the thing it is keeping alive is not one.
3. If it still pauses, Supabase Pro removes the problem by contract rather than by trick. Not
   worth paying for until the first two are shown to fail.

**Cost.** One more moving part (the external monitor) and one more thing that can itself break —
which is why the visible timestamp comes first and does not depend on it.
