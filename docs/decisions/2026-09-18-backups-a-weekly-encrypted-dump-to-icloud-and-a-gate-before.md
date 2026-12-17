# 2026-09-18 — Backups: a weekly encrypted dump to iCloud, and a gate before production

**Decision.** Production is dumped weekly by a `launchd` job, compressed, **encrypted with `age` on
the laptop before the file touches iCloud**, then moved atomically into the synced folder. Rotation:
8 weekly plus 12 monthly. After a successful dump the script writes a row to a `backups` table, so
the app can show the backup's age beside the last-sync timestamp and turn it red after 10 days.
The passphrase lives in the owner's 1Password, not only on the laptop.

**Gate, and it is hard: no real sync writes to production until this runs and has been restored from
once.** Restore drill repeated quarterly.

**Why this matters more here than usual.** Supabase Free has no automatic backups at all — their own
documentation says "We recommend that free tier plan projects regularly export their data using the
Supabase CLI `db dump` command and maintain off-site backups" (verified 2026-09-18). And the database
holds the raw payloads, which Lazur only serves for a rolling twelve months. Losing it is not
"re-sync" — it is the permanent loss that D08 and R14 exist to prevent. A database with no backup
silently cancels both of those decisions.

**Why weekly is sufficient, not a compromise.** Restoring a seven-day-old dump costs nothing
permanent: a re-sync recovers everything still inside the bank's twelve-month window. For the gap to
matter the backup would have to be older than a year.

**Sizes, measured against the spike's real pull rather than estimated.** 1801 transactions across 40
raw pages = 1.6 MB (~890 B per transaction). One sync run over two connections with a seven-day
window ≈ 24 transactions ≈ 50 KB; four runs a day is **~70 MB a year**, almost all of it duplicate
pages from the deliberate overlap. A compressed weekly dump is single-digit MB in year one.
**Consequence to act on before it bites:** Supabase Free caps the database at 500 MB, so the raw
table alone reaches it in roughly six years. A retention decision is owed before then.

**Why iCloud, with its cost stated.** It is off-site, free, on every device, and needs no new habit
from an owner whose weakest dimension is follow-through — a backup that depends on him remembering
is not one. Its costs: a fourth vendor holding two people's complete financial history, and
"Optimize Mac Storage" can evict the local copy to a stub. Encrypting before the file arrives
removes the first; the second is why the restore drill is scheduled rather than hoped for.

**Rejected.** Supabase Pro ($25/mo, 7 daily backups): zero work, but it is their copy in their cloud
and does not survive losing the account — a complement, not a substitute. A scheduled GitHub Action:
runs whether or not the laptop is on, but needs the database password in GitHub secrets, a fifth
place holding the keys to the data, which is a worse trade than iCloud. An external drive: best
isolation, worst adherence.

→ ZASADA: "mamy backup" to zdanie o odtworzeniu, nie o kopiowaniu. Dopóki nikt z niego nie odtworzył
bazy, to hipoteza. I backup, którego awarii nie widać, wraca do tej samej pułapki co cichy sync.
