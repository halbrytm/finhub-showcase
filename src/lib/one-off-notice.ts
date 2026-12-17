// A one-off notice from one screen to the next (budget E2 round 2, frame B7 note `GfYNk`: „zapis od
// razu przypina i wraca do B5 z dymkiem”). The screen that saves notes what the next screen should say
// before it navigates there (`noteNotice`); the screen at that path reads it as it mounts
// (`readNotice`, from a state initializer) and spends it once mounted (`spendNotice`, from an effect),
// so it shows once — the same two halves as `place-memory.ts`'s `returningPlace` and `takeReturn`.
//
// Browser memory only, as `place-memory.ts` keeps its places: nothing in `sessionStorage`, nothing in
// the address, so a reload, another tab or a typed address never shows it again. One notice per path,
// a later one replacing an earlier one. A path is a pathname without its query
// (`/transakcje/<id>`), so the screen finds it whatever return address (`wroc`) it was opened with.
//
// Browser-only state: notes are made only in a save's handler, in the browser. `readNotice` also runs in
// the server's render of the screen, where nothing is ever noted, so it is `null` there — and on a cold
// load in the browser too, which is why the first render never differs from the server's.

const notices = new Map<string, string>();

/** The screen at `path` should say `text` once, when it next mounts. */
export function noteNotice(path: string, text: string): void {
  notices.set(path, text);
}

/** The notice waiting for the screen at `path`, if any. Reads only: it may be called during render,
 * any number of times. */
export function readNotice(path: string): string | null {
  return notices.get(path) ?? null;
}

/** The screen at `path` has mounted: its notice, shown or not, is spent. */
export function spendNotice(path: string): void {
  notices.delete(path);
}
