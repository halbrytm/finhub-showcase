"use server";

import { purgeClientCache } from "@/lib/cache/purge";
import { requireMember } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { performSaveItem, type ItemOutcome } from "@/lib/budget/items";
import { performPin } from "@/lib/budget/pins";

// „Nowa pozycja z tej transakcji” (task E2-c; spec §4.10: „pins the piece when the item is saved”;
// frame B7 note `GfYNk`). Two built writes, in this order, under one session check: B4b's item save
// (`performSaveItem` → `budget_save_item`) and E3's pin (`performPin` → `budget_pin`, B3a). There is no
// single database function for both, so they are two transactions: when the pin is refused after the
// item was saved, the item stays saved and the refusal comes back in `pinError`, so the form does not
// save it a second time. A lost response may replay both writes: the new form passes its stable
// creationKey through performSaveItem (#175), returning the first item, and budget_pin already
// returns without writing when that piece is pinned to that item (20261024100000, budget_pin).

function field(value: unknown, key: string): unknown {
  return (value as Record<string, unknown> | null)?.[key];
}

export type SaveAndPinOutcome =
  | Exclude<ItemOutcome, { ok: true }>
  | { ok: true; itemId: string; pinError: string | null };

/** `{item, piece: {transactionId, part}}`: `item` as `saveItem` takes it (a new item: no `id`). */
export async function saveItemAndPin(input: unknown): Promise<SaveAndPinOutcome> {
  await requireMember();
  const supabase = await createClient();
  const item = field(input, "item");
  const piece = field(input, "piece");
  // Only a new item: an existing one is pinned from the pin picker itself.
  if (field(item, "id") !== undefined && field(item, "id") !== null) return { ok: false, reason: "invalid" };
  const saved = await performSaveItem(supabase, item);
  if (!saved.ok) return saved;
  purgeClientCache();
  const pinned = await performPin(supabase, {
    transactionId: field(piece, "transactionId"),
    part: field(piece, "part") ?? null,
    itemId: saved.itemId,
  });
  return { ok: true, itemId: saved.itemId, pinError: pinned.ok ? null : pinned.error };
}
