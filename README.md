# FinHub

A household-finance app for two people, built between September and December 2026 by a non-programmer working with AI
coding agents. Bank data arrives on its own three times a day, every transaction is categorised through a
merchant → category table, and the month can be read in under thirty seconds on a phone. The interface is in Polish.

This repository is a published snapshot of a private one. The code, tests, schema and the working rules are here; the
product notes, session logs and anything describing the household's real money are not. The names of people and banks
in the code and tests are invented.

<p>
  <img src="docs/screenshots/miesiac.png" width="200" alt="Miesiąc: the month's balance, income and spending">
  <img src="docs/screenshots/budzet.png" width="200" alt="Budżet: plan against actual spending, line by line">
  <img src="docs/screenshots/oszczednosci.png" width="200" alt="Oszczędności: savings over the last twelve months">
  <img src="docs/screenshots/kategorie.png" width="200" alt="Kategorie: categories grouped by colour group">
</p>

The month, the budget, savings and categories, on an iPhone-sized screen. Every figure comes from the invented data the
end-to-end tests run on (`tests/e2e/screens.shots.spec.ts`).

## What is in it

- **The app:** Next.js as a mobile-first PWA on Vercel, TypeScript throughout, Postgres on Supabase.
- **Bank sync:** a Supabase Edge Function on pg_cron at 07:00, 13:00 and 20:00 Warsaw time, using three of the four
  daily PSD2 accesses through Enable Banking (read-only, no payment initiation).
- **Access:** two accounts, no sign-up. Every row-level-security policy asks for a household membership row *and* a
  session that passed TOTP; the word "authenticated" alone grants nothing.
- **Schema:** 89 forward-only migrations, the only way a schema changes in any environment.
- **Tests:** 483 Vitest files (about 8,400 tests, most against a real local Postgres) and 45 Playwright files in WebKit,
  because both users are on iPhones.

## How it was built

The owner decided what the app should do; agents wrote all the code. The working rules are what made that safe, and
they are the part most worth reading:

- **[`AGENTS.md`](AGENTS.md)**: the technical contract every agent reads first. Some paths it mentions (`.ai/`,
  `docs/production.md`) belong to the private repository and are not included here.
- **Separate roles:** a technical lead (`/cto`) cuts tasks and reads every diff, an implementer writes code but never
  its own tests, and a fresh verifier, by default from a different AI vendor, writes tests from the acceptance criteria
  and says yes or no. Contract: [`.ai/review/verifier-contract.md`](.ai/review/verifier-contract.md). Agent
  definitions: [`.claude/agents/`](.claude/agents/).
- **Two tiers of checking**, chosen by risk: a full verifier for money, schema and access rules, the sync, auth and
  anything that deletes data; a lighter check for the rest.
- **[`docs/decisions/`](docs/decisions/)**: 53 decisions, each with its reason and cost, so that none gets reversed by
  someone who no longer remembers why it was made.
- **Guards instead of good intentions:** [`scripts/redaction-guard/`](scripts/redaction-guard/) refuses a commit that
  contains real account data; [`scripts/ship-check/`](scripts/ship-check/) runs the whole suite on one commit, and a
  `pre-push` hook refuses a push to `main` without its stamp; `.claude/settings.json` blocks agents from every command
  that changes production.
- **[`docs/zasady.md`](docs/zasady.md)**: the principles the owner collected along the way (in Polish).

## Running it

It needs Node 24, a container runtime for the local Supabase stack, and Enable Banking credentials for the sync.

```bash
npm install
npm run db:start
npm test
```

`npm run dev` starts the app against the local stack. Without bank credentials the sync has nothing to read, but the
app and the test suite run.
