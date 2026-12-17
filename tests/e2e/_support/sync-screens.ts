import type { Locator } from '@playwright/test';
export { clearSyncScreens, screenBank, screenOutcome, screenRun, partFailure } from '../../support/sync-screen-fixture';
/** Dates follow today's Warsaw calendar, including DST; screen tests never rely on a historical date. */
export function screenClock() {
  const now = new Date(process.env.FINHUB_SE2_SCREEN_NOW ?? Date.now());
  const day = now.toLocaleDateString('sv-SE', { timeZone:'Europe/Warsaw' });
  const yesterday = new Date(Date.parse(`${day}T12:00:00Z`)-86_400_000).toISOString().slice(0,10);
  const offset = (date: string) => {
    const utc = new Date(`${date}T20:00:00Z`);
    const hour = Number(new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Warsaw',hour:'2-digit',hourCycle:'h23'}).format(utc));
    return `+0${hour-20}:00`;
  };
  const previous = `${yesterday}T20:00:00${offset(yesterday)}`;
  const current = new Date(now.getTime()-60_000).toISOString();
  const hour = Number(new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Warsaw',hour:'2-digit',hourCycle:'h23'}).format(now));
  const next = hour<7 ? 'dziś o 7:00' : hour<13 ? 'dziś o 13:00' : hour<20 ? 'dziś o 20:00' : 'jutro o 7:00';
  return { now, previous, current, next };
}
/** Check the actual range geometry, not the presence of a class or NBSP in source. */
export async function sentenceGeometry(locator: Locator, sentence: string) {
  return locator.evaluate((el, text) => {
    const node = el.firstChild!;
    const normalized = node.textContent!.replaceAll('\u00a0',' ');
    const start = normalized.indexOf(text);
    if (start < 0) throw new Error('Missing tier sentence');
    const sentenceRange = document.createRange();
    sentenceRange.setStart(node,start);sentenceRange.setEnd(node,start+text.length);
    const whole = document.createRange();whole.selectNodeContents(el);
    return { sentenceLines: [...sentenceRange.getClientRects()].length, detailLines: [...whole.getClientRects()].length };
  },sentence);
}
