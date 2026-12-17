# 2026-09-16 — Cloud from day one; the scheduler lives in Supabase, not Vercel

**Decision (the owner's, on the one-way door).** FinHub runs in the cloud from the start.
His reasoning, accepted: the same history already sits on Google Drive, and Supabase and
Vercel run better security than a laptop on a home network. Both true.

**Decision (mine, on the stack).** TypeScript throughout. Next.js as the PWA on Vercel.
Supabase for Postgres, auth, the Enable Banking sync as an Edge Function, and **pg_cron as
the scheduler**. The Enable Banking private key lives in Supabase secrets.

**Why the scheduler is Supabase and not Vercel.** Verified 2026-09-16:
- Vercel's Hobby plan caps cron at **once per day**, with ±59 minutes of imprecision; a more
  frequent expression fails at deployment. (vercel.com/docs/cron-jobs/usage-and-pricing)
- Supabase ships pg_cron enabled on every project including the free plan, and it can call an
  Edge Function through pg_net.
- PSD2 RTS Article 36(5) allows an AISP **four accesses per 24 hours** without the user
  present, and Enable Banking's FAQ confirms many banks enforce exactly that for background
  fetches, answering 429 `ASPSP_RATE_LIMIT_EXCEEDED` and advising a six-hour wait.

So: every six hours, which is precisely the regulatory maximum, on the free plan, with no
laptop involved. Vercel serves the app; its cron limit never comes into play.

**Reversing the earlier position.** An earlier draft kept the Enable Banking key on the laptop
and had the pull run locally, to separate the data from the access. That only works if the
laptop is on, which forfeits the main thing the owner wants from the cloud. His judgement about
the relative security of the two environments is better than mine was, and the constraint the
recommendation rested on was his to remove.

**What no scheduler can do.** Consent expires — 90 days at Orbita, 180 at Lazur — and renewing
it requires his own login at the bank under SCA. The sync will therefore stop, on a known date,
roughly four times a year, and nothing automated can prevent it.

Consequences, all of which belong in the first spec:
- A connection-health view showing each bank's real expiry, with a warning well before it.
- One-tap re-authorisation from the phone.
- The sync is idempotent, deduplicating on `entry_reference` — a job running four times a day
  necessarily re-fetches overlapping windows.
- **Failure is loud.** Stale data looks exactly like a quiet month. If a sync fails or a consent
  lapses and the app says nothing, he will read a wrong number and believe it.

**Cost.** Two vendors on free plans, and free plans change. The key sits in a third party's
secret store rather than on his disk. Supabase is reported to pause idle projects on the free
plan — unverified, and to confirm before launch; a six-hourly cron should count as activity,
but that is an assumption, not a fact.

→ ZASADA: an automation that can fail silently is worse than no automation. Without it you know
you have to check; with it you believe you do not.
