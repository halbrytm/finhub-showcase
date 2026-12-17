// Token values as the browser computes them, through a probe element — so a test compares a computed
// style to the token, not to a literal copied from globals.css.
import type { Locator, Page } from '@playwright/test';

export async function probe(page: Page, property: string, value: string): Promise<string> {
  return page.evaluate(([p, v]) => {
    const el = document.createElement('div');
    el.style.setProperty(p, v);
    document.body.append(el);
    const out = getComputedStyle(el).getPropertyValue(p);
    el.remove();
    return out;
  }, [property, value] as const);
}

export async function style(locator: Locator, ...properties: string[]): Promise<Record<string, string>> {
  return locator.evaluate((el, props) => {
    const s = getComputedStyle(el);
    return Object.fromEntries(props.map(p => [p, s.getPropertyValue(p)]));
  }, properties);
}

/** The duration/easing of the transition of `property` on the element (or `all`), as computed. */
export async function transitionOf(locator: Locator, property: string) {
  return locator.evaluate((el, prop) => {
    const s = getComputedStyle(el);
    const split = (v: string) => v.split(/,(?![^(]*\))/).map(x => x.trim());
    const props = split(s.transitionProperty);
    let i = props.indexOf(prop);
    if (i < 0) i = props.indexOf('all');
    if (i < 0) return null;
    const pick = (v: string) => { const a = split(v); return a[i % a.length]!; };
    return { duration: pick(s.transitionDuration), easing: pick(s.transitionTimingFunction) };
  }, property);
}
