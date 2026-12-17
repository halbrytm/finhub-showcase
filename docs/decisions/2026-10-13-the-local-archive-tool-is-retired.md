# 2026-10-13 — The local archive tool is retired, not repaired

**Status: decided by /cto (a two-way door: the code is in git history).**

## The decision

`scripts/local-archive/` (`npm run archive`, `archive:restore`) and the `predb:reset` hook that ran it before every
`npm run db:reset` are deleted, with their tests. The archives already on disk under `~/.local/share/finhub/archive/`
are left untouched; they are `age`-encrypted `pg_dump` files and can be decrypted by hand with the owner's key if ever
needed. The key pair `~/.config/finhub/archive-key.{pub,txt}` stays: `scripts/production-backup/` uses it.

## Why

- **It protected nothing.** Real data left the local stack on 2026-09-21; the local database is a test environment
  kept empty (AGENTS.md; measured 2026-10-13: 0 transactions, 0 accounts, 0 bank connections).
- **It cost a secret's exposure.** Every agent's reset of a non-empty test database dumped it and verified the dump with
  the owner's real private key (handoff, 2026-10-09; reported by the #100 implementer, found by the #95 verifier).
- **It no longer worked.** `restore` always rolled back against the current schema (board #59, review O6), and its
  table list covered 10 of 28 tables.
- Repairing it (add 18 tables, fix restore, keep it off the key) is work that protects an empty database.

## Cost

No one-command way to snapshot and restore the local database. If real data ever has to live locally again, that is
the moment to rebuild one — against `scripts/production-backup/`'s pattern, not this one's.

Superseded: the 2026-09-21 entry on refusing a smaller archive applies only to the retired tool.
