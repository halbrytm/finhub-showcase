# 2026-09-21 — The production backup, and what `--schema public` was hiding

**Decision.** `npm run backup` streams `supabase db dump --data-only --use-copy --schema public`
into `gzip` into `age`, writes the encrypted file under a temporary name in the destination
directory, decrypts and verifies it can be read back, renames it atomically, rotates old backups,
and records the run in `public.backups` on production. The plaintext dump never exists on disk. It
encrypts to the same `age` recipient the local archive already uses, and there is deliberately no
restore-into-production command.

**The finding that mattered, and nobody asked for it.** `supabase db dump --data-only --use-copy`
with no `--schema` flag pulls **47–51 tables across four schemas**, `auth.users` among them — two
people's password hashes — where the intended scope is the eleven tables in `public`. The
implementer measured this rather than assuming, and the verifier confirmed it independently on a
separate run. Without the flag, every weekly backup in iCloud would have carried the household's
credentials alongside its transactions, and nothing in the criteria would have caught it.

→ ZASADA: a tool's default is the answer to somebody else's question. Whenever something copies
data "in full", measure what "full" means before trusting it.

**The second finding, and it is the same lesson as four days ago.** A failed `public.backups` insert
printed the database password. Not through anything anyone wrote deliberately: Node builds
`execFileSync`'s `error.message` from the whole command line, `--db-url` was on that command line,
and the error path printed the message. This is precisely how the production key leaked on
2026-09-20, through a diagnostic's error handling. Every subprocess failure in this tool now reports
captured stderr or a system error code and never the error's own message.

→ ZASADA: secrets escape through error paths, because that is the code nobody reads twice. The
success path is exercised on every run; the failure path is seen once, on the day it is written.

**Decisions inside it worth keeping.** Row counts are read back out of the encrypted file rather
than queried live, so the recorded counts describe the backup rather than the database at a nearby
moment. Rotation is a pure function of the file names given and never reads the clock, and it
refuses any name that does not round-trip exactly — an impossible date like `2030-02-31` silently
normalises to March, which would have made a foreign file look managed and therefore deletable. A
failed bookkeeping insert keeps the verified backup and still exits non-zero: destroying a good
backup over a failed row would be worse than the failure being reported.

**What is not done, and it is the gate's last inch.** The backup has never run against real
production — the session's permission classifier refuses it, correctly — and nothing has been
restored from it. **The gate is not passed until it has been.** `launchd`, the iCloud destination
and the backup-age display remain open.

**The thing the owner must do, and it is not optional.** The backups are encrypted to a keypair
whose private half lives only at `~/.config/finhub/archive-key.txt` on one laptop. The 2026-09-18
decision said "passphrase in 1Password", but an unattended weekly job cannot be prompted for a
passphrase, so the thing to protect is that file. **If it is lost with the laptop, every off-site
backup is undecryptable at exactly the moment it is needed.** One identity, not two, is deliberate:
one file he will actually safeguard beats two of which he safeguards one.
