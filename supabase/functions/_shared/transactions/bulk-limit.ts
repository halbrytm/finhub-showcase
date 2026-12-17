// The most transactions one bulk action takes (#213): "Przypisz" and its budget modes, "Spróbuj
// ponownie", and "Oznacz jako przelew własny". One number for the selection bars and the bulk
// drawer (which refuse to send more) and for every endpoint that receives a selection (which
// refuse it anyway, as defence in depth). A month is a few hundred rows (spec §6.6), so a selection
// past this is one the screen could only make through „Zaznacz wszystkie" over years of history.

export const MAX_BULK_IDS = 2000;

/** True when a selection of `count` rows is more than one bulk action takes. */
export function overBulkLimit(count: number): boolean {
  return count > MAX_BULK_IDS;
}
