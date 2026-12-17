import { compareInstants } from "@shared/seen/instant.ts";
import { newToMember, type SeenCandidate, type SeenMember } from "@shared/seen/rule.ts";
import { createClient } from "@/lib/supabase/server";

// The database side of "new to me" (job 2, spec §6.2): reading the caller's seen state and the
// rows they have cleared. The rule itself is `_shared/seen/rule.ts`, the only copy; nothing here
// re-expresses it. This file fetches candidates and hands them to it.

type Supabase = Awaited<ReturnType<typeof createClient>>;

interface SeenRecord {
  user_id: string;
  seen_at: string;
  baseline: string;
}

function toMember(record: SeenRecord | null, fallbackUserId: string): SeenMember {
  return record === null
    ? { userId: fallbackUserId, state: null }
    : { userId: record.user_id, state: { seenAt: record.seen_at, baseline: record.baseline } };
}

/**
 * Calls `open_app()`: the member opened the app now. Returns the caller's state after it, whose
 * `baseline` is what "new" is measured against. Called by Home on every render, which is every
 * foreground (spec §6.2). Throws on an error: a failed call must not read as "nothing is new".
 */
export async function openApp(supabase: Supabase): Promise<SeenMember> {
  const { data, error } = await supabase.rpc("open_app");
  if (error) throw new Error(`open_app: ${error.message}`);
  return toMember(data as SeenRecord, "");
}

/** The caller's seen state as it is stored, without moving it. A member with no row sees nothing
 * as new (the rule returns false on a null state). Used by screens other than Home. */
export async function readSeenMember(supabase: Supabase): Promise<SeenMember> {
  const { data, error } = await supabase.from("member_seen").select("user_id, seen_at, baseline");
  if (error) throw new Error(`member_seen: ${error.message}`);
  const records = data as SeenRecord[];
  return toMember(records[0] ?? null, "");
}

// An `in (...)` list is part of the URL, so the ids are asked for in chunks.
const CLEARED_CHUNK = 100;

/** How a caller finds which of some ids it has cleared: `clearedAmong`, or a render's shared lookup
 * (`sharedClearedLookup`). */
export type ClearedLookup = (ids: readonly string[]) => Promise<string[]>;

/** Of `ids`, the ones the caller has cleared (`transaction_cleared`). */
export async function clearedAmong(supabase: Supabase, ids: readonly string[]): Promise<string[]> {
  const chunks: string[][] = [];
  for (let at = 0; at < ids.length; at += CLEARED_CHUNK) chunks.push(ids.slice(at, at + CLEARED_CHUNK));
  // The chunks are independent: they go out together, in one round (#114).
  const found = await Promise.all(
    chunks.map(async (chunk) => {
      const { data, error } = await supabase.from("transaction_cleared").select("transaction_id").in("transaction_id", chunk);
      if (error) throw new Error(`transaction_cleared: ${error.message}`);
      return (data as { transaction_id: string }[]).map((record) => record.transaction_id);
    }),
  );
  return found.flat();
}

/**
 * `clearedAmong` for one render whose loaders ask about overlapping ids (Transakcje's month and its
 * opening page hold the same new rows, #114): an id already asked about is not asked again, so the
 * table is never read twice with the same filter. Each answer is the database's for that id; which
 * call asked first changes nothing. Lives as long as the render that creates it.
 */
export function sharedClearedLookup(supabase: Supabase): ClearedLookup {
  const asked = new Map<string, Promise<ReadonlySet<string>>>();
  return async (ids) => {
    const missing = [...new Set(ids)].filter((id) => !asked.has(id));
    if (missing.length > 0) {
      const read = clearedAmong(supabase, missing).then((found) => new Set(found));
      read.catch(() => undefined); // awaited below by whichever call needs it
      for (const id of missing) asked.set(id, read);
    }
    const reads = await Promise.all([...new Set(ids.map((id) => asked.get(id)!))]);
    return ids.filter((id) => reads.some((found) => found.has(id)));
  };
}

/**
 * The rows, among `candidates`, that are new to `member`. The candidates are fetched by the caller
 * already narrowed by `inserted_at > baseline` where it can; the rule checks that again, so a
 * wider set is only slower, never wrong.
 */
export async function newAmong<T extends SeenCandidate>(
  supabase: Supabase,
  member: SeenMember,
  candidates: readonly T[],
  lookup: ClearedLookup = (ids) => clearedAmong(supabase, ids),
): Promise<T[]> {
  if (member.state === null) return [];
  // Narrowing only, to keep the cleared lookup small: the candidate fetch of spec §6.2
  // (`inserted_at > baseline`). The rule applies the same test again.
  const { baseline } = member.state;
  const later = candidates.filter((row) => compareInstants(row.insertedAt, baseline) > 0);
  if (later.length === 0) return [];
  const cleared = await lookup(later.map((row) => row.id));
  return newToMember(later, member, cleared);
}
