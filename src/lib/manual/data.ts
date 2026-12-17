import { authorLabel, readMemberNames, type MemberNames } from "@/lib/comments/read";
import { early } from "@/lib/early";
import { readAll } from "@/lib/supabase/read-all";
import type { Supabase } from "@/lib/transakcje/merchant-state";

// What the manual-balance screens and Home read about manual items, through the signed-in member's
// own session (RLS decides what comes back).

/** Entries the item's drawer lists (AC13). */
export const MANUAL_HISTORY_LENGTH = 12;

export interface ManualEntryRecord {
  /** `YYYY-MM-DD`. */
  as_of: string;
  /** Unsigned grosze. */
  amount_minor: number;
  note: string | null;
  /** "Ty", the other member's display name, or "Druga osoba". */
  author: string;
}

export interface ManualItemRecord {
  id: string;
  name: string;
  item_group: "konta" | "oszczednosci" | "zobowiazania";
  /** Newest `as_of` first, at most `MANUAL_HISTORY_LENGTH`; the first is the current balance (AC12). */
  entries: ManualEntryRecord[];
}

/**
 * Active manual items in creation order, each with its newest entries. The current balance is the
 * entry with the latest `as_of`, so each item's entries are read ordered by `as_of` descending, not
 * by when they were saved (AC12). One bounded read per item (at most 12 rows), so no read can
 * reach the API's 1000-row cap however long the history grows.
 *
 * The member names an entry's author is drawn from are asked for alongside the items, not after the
 * entries (#114: one round fewer), and used only when an entry exists — so a failed names read with
 * no entry to attribute still changes nothing. `names`, when given, is that read as this render
 * already started it (shared with the screen that needs the names too).
 */
export async function loadManualItems(
  supabase: Supabase,
  names: Promise<MemberNames> = early(readMemberNames(supabase)),
): Promise<ManualItemRecord[]> {
  const items = await supabase
    .from("manual_items")
    .select("id, name, item_group")
    .is("archived_at", null)
    .order("position", { ascending: true });
  if (items.error) throw new Error(`manual_items: ${items.error.message}`);
  const rows = items.data as { id: string; name: string; item_group: ManualItemRecord["item_group"] }[];
  if (rows.length === 0) return [];

  const histories = await Promise.all(
    rows.map(async (item) => {
      const result = await supabase
        .from("manual_balances")
        .select("as_of, amount_minor, note, entered_by")
        .eq("item_id", item.id)
        .order("as_of", { ascending: false })
        .limit(MANUAL_HISTORY_LENGTH);
      if (result.error) throw new Error(`manual_balances: ${result.error.message}`);
      return result.data as { as_of: string; amount_minor: number; note: string | null; entered_by: string }[];
    }),
  );

  let memberNames: ReadonlyMap<string, string> = new Map<string, string>();
  let callerId: string | null = null;
  if (histories.some((entries) => entries.length > 0)) {
    ({ names: memberNames, callerId } = await names);
  }

  return rows.map((item, index) => ({
    ...item,
    entries: histories[index]!.map((entry) => ({
      as_of: entry.as_of,
      amount_minor: Number(entry.amount_minor),
      note: entry.note,
      author: authorLabel(entry.entered_by, callerId, memberNames),
    })),
  }));
}


/** One entry of an item without its author: what the item screen's overwrite warning needs (ED6). */
export interface ManualEntryStateRecord {
  /** `YYYY-MM-DD`. */
  as_of: string;
  /** Unsigned grosze. */
  amount_minor: number;
  note: string | null;
}

/**
 * Every `(as_of, amount_minor, note)` of one item, newest first: a second, narrow read beside the 12-row
 * history, so the warning covers any date and not only the listed ones (edit-delete-undo spec §7, ED6's
 * data). Paged, so no read reaches the API's row cap however long the history grows.
 */
export async function loadManualEntryStates(supabase: Supabase, itemId: string): Promise<ManualEntryStateRecord[]> {
  const rows = await readAll<{ as_of: string; amount_minor: number; note: string | null }>(
    "manual_balances",
    (from, to) =>
      supabase
        .from("manual_balances")
        .select("as_of, amount_minor, note")
        .eq("item_id", itemId)
        .order("as_of", { ascending: false })
        .range(from, to),
  );
  return rows.map((row) => ({ as_of: row.as_of, amount_minor: Number(row.amount_minor), note: row.note }));
}
