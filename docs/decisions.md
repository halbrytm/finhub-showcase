# Decision journal

One entry per decision that would be expensive to reverse, that takes on deliberate debt, or whose
rejected alternative will not be obvious in six months. **This file is the index, newest first; each
entry lives in its own file under `docs/decisions/`.** Read the index at the start of a session and
open an entry only when the work touches it. A reference such as "`docs/decisions.md`, 2026-09-19"
resolves through the date and title here.

**Adding one:** write `docs/decisions/YYYY-MM-DD-short-slug.md` (heading `# YYYY-MM-DD — <the
decision as a sentence>`, then the decision, why, and its cost or reversibility), and add one line at
the top of the list below. Mark an entry that a later one supersedes, here and inside it.

Split out of a single 82 kB file on 2026-09-26; nothing was reworded.

- 2026-12-11 — [The #269 warm ping stays, without an end date](decisions/2026-12-11-warm-ping-kept-permanently.md)
- 2026-11-14 — [UI work looks up Modern Web Guidance first, pinned and without telemetry](decisions/2026-11-14-modern-web-guidance.md)
- 2026-11-13 — [Docker runs on demand, stopped after work, shared rules with RekoHub](decisions/2026-11-13-docker-on-demand.md)
- 2026-10-30 — [A push to main is refused unless the whole suite passed on that commit](decisions/2026-10-30-push-to-main-only-after-a-full-run.md)
- 2026-10-28 — [Login rate limit counted against Vercel's address: accepted, not wired](decisions/2026-10-28-login-rate-limit-counted-per-server-accepted.md)
- 2026-10-15 — [Usage events go to PostHog Cloud EU, named events only](decisions/2026-10-15-usage-events-go-to-posthog-eu.md)
- 2026-11-06 — [PostHog's own capture on, masked; transaction context on single-row actions](decisions/2026-11-06-posthog-own-capture-masked.md)
- 2026-10-14 — [The list's whole-history search matches text in the database](decisions/2026-10-14-list-search-matches-text-in-the-database.md)
- 2026-10-13 — [The local archive tool is retired, not repaired](decisions/2026-10-13-the-local-archive-tool-is-retired.md)
- 2026-10-08 — [Models are routed by task class, and K3 gets an Opus implementer on trial](decisions/2026-10-08-model-routing-by-task-class.md)
- 2026-10-03 — [Verification has two tiers, chosen by risk when /cto cuts the task](decisions/2026-10-03-verification-has-two-tiers.md)
- 2026-09-30 — [TOTP is mandatory and enforced by the database; GoTrue's code tolerance is accepted](decisions/2026-09-30-totp-is-mandatory-and-enforced-in-the-database.md)
- 2026-09-29 — [The transaction list loads in keyset pages of 50; Home loads its two days whole](decisions/2026-09-29-transaction-list-loads-by-keyset-pages-of-50.md)
- 2026-09-26 — [Each state file has one job, and the decision journal is an index](decisions/2026-09-26-each-state-file-has-one-job.md)
- 2026-09-24 — [A joined transaction takes its own spreadsheet row's category, not its merchant's majority](decisions/2026-09-24-a-joined-transaction-takes-its-own-spreadsheet-rows-category.md)
- 2026-09-24 — [The history import reads the spreadsheet with SheetJS, from its own CDN](decisions/2026-09-24-the-history-import-reads-the-spreadsheet-with-sheetjs-from-i.md)
- 2026-09-23 — ["Nothing to do" is its own status, and a recovered connection stops showing red](decisions/2026-09-23-nothing-to-do-is-its-own-status-and-a-recovered-connection-s.md)
- 2026-09-21 — [The restore drill, and the discrepancy it found that the move had not](decisions/2026-09-21-the-restore-drill-and-the-discrepancy-it-found-that-the-move.md)
- 2026-09-21 — [A run always records what it did, and a failure is contained to one bank](decisions/2026-09-21-a-run-always-records-what-it-did-and-a-failure-is-contained.md)
- 2026-09-21 — [Implementation moves to a local model; management and verification do not](decisions/2026-09-21-implementation-moves-to-a-local-model-management-and-verific.md) *(paused by the owner 2026-09-23 — superseding note inside; current policy `docs/agent-routing.md`)*
- 2026-09-21 — [The production backup, and what `--schema public` was hiding](decisions/2026-09-21-the-production-backup-and-what-schema-public-was-hiding.md)
- 2026-09-21 — [A restore refuses a backup smaller than one you still have](decisions/2026-09-21-a-restore-refuses-a-backup-smaller-than-one-you-still-have.md) *(superseded 2026-10-13 — the tool is retired)*
- 2026-09-21 — [The rule against writing real data down gets a mechanism, not more resolve](decisions/2026-09-21-the-rule-against-writing-real-data-down-gets-a-mechanism-not.md)
- 2026-09-20 — [A balance stores the date the bank gave, including when it gave none](decisions/2026-09-20-a-balance-stores-the-date-the-bank-gave-including-when-it-ga.md)
- 2026-09-20 — [A port that can be omitted is a feature that can vanish silently](decisions/2026-09-20-a-port-that-can-be-omitted-is-a-feature-that-can-vanish-sile.md)
- 2026-09-19 — [The merchant is the counterparty, and the description is only the fallback](decisions/2026-09-19-the-merchant-is-the-counterparty-and-the-description-is-only.md)
- 2026-09-19 — [The sync is an Edge Function that refuses every caller but itself](decisions/2026-09-19-the-sync-is-an-edge-function-that-refuses-every-caller-but-i.md)
- 2026-09-19 — [The resume point is per account, and written after every page](decisions/2026-09-19-the-resume-point-is-per-account-and-written-after-every-page.md)
- 2026-09-19 — ["Verbatim" admits no size cap, and the verifier overruled /cto to say so](decisions/2026-09-19-verbatim-admits-no-size-cap-and-the-verifier-overruled-cto-t.md)
- 2026-09-19 — [The PSD2 access budget is enforced in the database, and claimed before the bank is called](decisions/2026-09-19-the-psd2-access-budget-is-enforced-in-the-database-and-claim.md)
- 2026-09-19 — [Every future `public` table starts closed to `anon`](decisions/2026-09-19-every-future-public-table-starts-closed-to-anon.md)
- 2026-09-19 — [A new bank connection expires the old one, but only if it works](decisions/2026-09-19-a-new-bank-connection-expires-the-old-one-but-only-if-it-wor.md)
- 2026-09-18 — [Access is a membership row, not the word "authenticated"](decisions/2026-09-18-access-is-a-membership-row-not-the-word-authenticated.md)
- 2026-09-18 — [`[auth.email] enable_signup` is not a sign-up flag, and it locked both users out](decisions/2026-09-18-auth-email-enable-signup-is-not-a-sign-up-flag-and-it-locked.md)
- 2026-09-18 — [Three environments, and migrations in git are the only path to a schema](decisions/2026-09-18-three-environments-and-migrations-in-git-are-the-only-path-t.md)
- 2026-09-18 — [Backups: a weekly encrypted dump to iCloud, and a gate before production](decisions/2026-09-18-backups-a-weekly-encrypted-dump-to-icloud-and-a-gate-before.md)
- 2026-09-18 — [Domain logic lives in `supabase/functions/_shared/`, in one copy for two runtimes](decisions/2026-09-18-domain-logic-lives-in-supabase-functions-shared-in-one-copy.md)
- 2026-09-18 — [The toolchain, pinned deliberately against latest](decisions/2026-09-18-the-toolchain-pinned-deliberately-against-latest.md)
- 2026-09-17 — [Categorisation is a lookup table, not a rule engine](decisions/2026-09-17-categorisation-is-a-lookup-table-not-a-rule-engine.md)
- 2026-09-17 — [A category holds both directions, and its figure is always a net](decisions/2026-09-17-a-category-holds-both-directions-and-its-figure-is-always-a.md)
- 2026-09-17 — [Two users on shared household data, and sign-up must be closed](decisions/2026-09-17-two-users-on-shared-household-data-and-sign-up-must-be-close.md)
- 2026-09-17 — [The sync fetches wide; the display window is a filter](decisions/2026-09-17-the-sync-fetches-wide-the-display-window-is-a-filter.md)
- 2026-09-17 — [One-tap re-authorisation deferred out of the first slice](decisions/2026-09-17-one-tap-re-authorisation-deferred-out-of-the-first-slice.md)
- 2026-09-16 — [Supabase free-plan pausing is real; the defence is a visible sync timestamp](decisions/2026-09-16-supabase-free-plan-pausing-is-real-the-defence-is-a-visible.md)
- 2026-09-16 — [Cloud from day one; the scheduler lives in Supabase, not Vercel](decisions/2026-09-16-cloud-from-day-one-the-scheduler-lives-in-supabase-not-verce.md)
- 2026-09-16 — [The two banks share almost no fields; normalisation is not optional](decisions/2026-09-16-the-two-banks-share-almost-no-fields-normalisation-is-not-op.md)
- 2026-09-16 — [Advertised consent validity is not a promise](decisions/2026-09-16-advertised-consent-validity-is-not-a-promise.md)
- 2026-09-16 — [The coverage report is computed from observed keys, not expected ones](decisions/2026-09-16-the-coverage-report-is-computed-from-observed-keys-not-expec.md)
- 2026-09-16 — [Report redaction matches the whole key path, not the last segment](decisions/2026-09-16-report-redaction-matches-the-whole-key-path-not-the-last-seg.md)
- 2026-09-16 — [Known limitations accepted in the spike, not fixed](decisions/2026-09-16-known-limitations-accepted-in-the-spike-not-fixed.md)
- 2026-09-16 — [Repository initialised, secrets kept outside it](decisions/2026-09-16-repository-initialised-secrets-kept-outside-it.md)
- 2026-09-16 — [Enable Banking spike is throwaway Python, not the start of the app](decisions/2026-09-16-enable-banking-spike-is-throwaway-python-not-the-start-of-th.md)
- 2026-09-16 — [Application stack deliberately not decided yet](decisions/2026-09-16-application-stack-deliberately-not-decided-yet.md) *(superseded — the stack was decided 2026-09-16/18, see the entries above)*
