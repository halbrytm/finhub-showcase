// The pressed state of a list line without a card of its own (spec §4.7, M1/M2): `fill-muted` while a
// finger is down, with no transition, on a layer that reaches 8 px beyond the line on each side
// (radius 8) so that content never moves. Built for the Miesiąc figure lines (#95) and shared since
// #99 by every other such line. No directive: plain markup, drawn from a server or a client file.

/**
 * The layer. The line is the `group` and `relative isolate`, and has this as a child; the layer
 * sits behind the content wherever it stands in the markup (`-z-10` inside the line's own stacking
 * context). In a line whose first `aria-hidden` span is a colour dot, put the layer LAST: it is an
 * `aria-hidden` span too, and a locator for the dot (`span[aria-hidden=true]` `.first()`) must find the
 * dot, not the layer (category drawer lines). `indented` starts the
 * layer 8 px before an indented dot, `left-3`, not at the list's edge (M2 `lwm7p`). A disabled
 * line shows none: the layer reads `:active` only on a line that is neither `:disabled` nor
 * `aria-disabled` (AC23).
 */
export function PressedLayer({ indented = false }: { indented?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`absolute inset-y-0 -right-2 -z-10 hidden rounded-segment bg-fill-muted group-[:active:not(:disabled):not([aria-disabled=true])]:block ${
        indented ? "left-3" : "-left-2"
      }`}
    />
  );
}

/** The classes every pressable line shares: the group the layer reads, and the stacking context
 * that keeps the layer behind the content. `[-webkit-tap-highlight-color:transparent]` because the
 * pressed layer is the only feedback (the browser's own grey flash would double it). */
export const LINE_BASE = "group relative isolate [-webkit-tap-highlight-color:transparent]";
