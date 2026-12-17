// „Anuluj” on the item form (B4) as the browser's Back (owner's phone test, 2026-10-28): a new item
// opened by „+ Dodaj” on the budget month, cancelled, came back at the top of the month, because
// „Anuluj” was a link and a link mounts the month anew; the edge-swipe Back came back where „+ Dodaj”
// was, because a traversal is the browser's to restore. So when the screen „Anuluj” goes to is the
// history entry right behind the form, „Anuluj” is a `history.back()`; otherwise (a cold open of the
// form's address, a reload, a form reached any other way) it stays the link it was.
//
// The same two halves as `place-memory.ts` (`rememberPlace` at the tap, `returningPlace`/`takeReturn`
// by the screen that mounts), here for the opener rather than for a scroll position:
//   - Opening: the tap that opens the form (`OpensFormLink`: „+ Dodaj” on the month, „Edytuj” on the
//     item screen B3) notes the address it leaves and the one it goes to (`noteFormOpening`).
//   - Arriving: the form that mounts takes the note (`takeFormOpening`) and keeps the answer for as
//     long as it stays mounted. It is the screen behind only if the note is fresh, was made for the
//     address the form is showing, and was made on the very screen „Anuluj” goes to.
// A form that mounts again later (Back and Forward to it, a reload) finds no note and keeps the link:
// it cannot know what is behind it any more, and the link is never wrong, only less kind.
//
// Browser-only state; the server never calls any of this (a tap, an effect).

/** How long a note waits for its form: the server's render of it on a slow connection. A note nobody
 * took (the navigation failed) goes stale. As `place-memory.ts`'s return mark. */
const NOTE_MS = 30_000;

let note: { from: string; to: string; at: number } | null = null;

function here(): string {
  return `${window.location.pathname}${window.location.search}`;
}

/** A tap opens the item form at `to` (its link's address), leaving the screen on display now: at
 * `from`, the address that screen goes by (the budget month's `budgetMonthHref`, which a month reached
 * by a bare `/miesiac/budzet` or an out-of-range month does not show in its own address), or the
 * address it is showing. */
export function noteFormOpening(to: string, from?: string): void {
  if (typeof window === "undefined") return;
  note = { from: from ?? here(), to, at: Date.now() };
}

/** The item form has mounted: whether the screen at `back` (where its „Anuluj” goes) is the history
 * entry right behind it, opened by the tap noted above. The note is spent either way. */
export function takeFormOpening(back: string): boolean {
  const taken = note;
  note = null;
  return taken !== null && Date.now() - taken.at <= NOTE_MS && taken.to === here() && taken.from === back;
}
