# 2026-09-21 — The restore drill, and the discrepancy it found that the move had not

**The gate is passed.** The production backup was made, restored, and the restored data compared
against an independent copy. No scheduled sync had been allowed to start before this; it may now.

**What was done.** The 236 090-byte encrypted backup (3 544 111 bytes of SQL, compressed about
fifteen-fold) was decrypted, decompressed and loaded into the empty local stack — **not** into
production. Then the per-table checksums of the restored data were compared against the manifest of
the archive taken from the laptop *before* the data was moved to production, using the archive
tool's own order-independent algorithm. Two paths — laptop → production → backup → restored, and
laptop → archive — converging on the same figures.

**What that proves and what it does not.** It proves the file is a real, loadable dump and that its
contents are the data we believe they are. It does not prove a restore *into the production project*
specifically, which would have meant wiping production to find out. That trade was made deliberately
and is the residual gap: the risk of wiping the only live copy to test the permissions path is
larger than the risk the path is broken.

**The finding.** Six of the seven data tables matched byte for byte, including all 1239 transactions
and all 38 raw payloads. `raw_payloads` did not — and the cause is `/cto`'s own migration script,
which lost sub-millisecond precision on `fetched_at` when it copied the data to production over
PostgREST: the Postgres driver hands a `timestamptz` back as a JavaScript `Date`, which carries
milliseconds, and Postgres stores microseconds. Confirmed rather than assumed: **all 38 restored
rows land on exact millisecond boundaries**, which happens by chance with probability (1/1000)^38.

**Why the move's own verification missed it.** That verification compared `raw_payloads` on
`id`, `connection_id`, `endpoint`, `page_index` and `http_status`, and compared every `payload`
separately and exactly. It never compared `fetched_at`. `/cto` checked what it thought to check, and
a checksum over a chosen subset of columns proves exactly that subset and nothing else.

→ ZASADA: a comparison is only as wide as the columns you put in it, and the ones you leave out are
the ones you were not worried about — which is the same list as the ones you will not notice losing.

**Decision: leave it.** `fetched_at` records when we asked the bank. Nothing orders, joins or
reasons at sub-millisecond resolution, and re-copying 38 rows to recover digits with no meaning
would mean another supervised production write for nothing. Recorded so that a future comparison of
laptop against production does not read it as corruption.
