// The top band (owner + /pm-cpo, 2026-10-28): one opaque strip over the status bar on every screen of
// the home-screen app, and only there. iOS 26 blurs the top edge of a home-screen web app ("scroll edge
// effect"); WebKit skips it when a fixed, full-width, opaque box more than ~10 px tall covers that edge,
// and this is that box. It was a trial on Więcej first and worked on the owner's phone.
//
// Rendered once, by the root layout, beside every screen rather than inside the app shell: the category
// screen hides the shell (`display: none`) and must keep the band, and the planning and login screens
// have no shell. Everything it looks like is `.top-band` in `globals.css`: hidden outside
// `display-mode: standalone`, `max(env(safe-area-inset-top), 12px)` tall (`--top-band`), in the screen's
// page background (`--top-band-color`). A screen's own pinned bar pins at `--top-band`, directly under it.
export function TopBand() {
  return <div aria-hidden="true" data-top-band="" className="top-band" />;
}
