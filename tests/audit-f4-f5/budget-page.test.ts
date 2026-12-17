/**
 * #186 (audit F4) C1 — Budżet on a closed month, as the page decides it (the browser's layout is
 * tests/e2e/miesiac.spec.ts „audit-f4-f5”). Written from C1's words: on a closed month the header is told the
 * month is closed (the padlock after the title and in the pinned bar), the month sheet is told every closed
 * month, and the shared closed banner „Miesiąc zamknięty {d.mm} · {kto} · Odblokuj” sits directly under the
 * header; on an open month none of them. A month is closed only once it is past (Miesiąc's `monthKind`).
 * No database: `readClosures` is replaced by invented closures; every other read is the budget-e1 fixture.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { data, input } from '../budget-e1/fixtures.ts';

const h = vi.hoisted(() => ({
  load: vi.fn(),
  guard: vi.fn(),
  closures: vi.fn(),
  header: [] as Record<string, unknown>[],
}));
vi.mock('@/lib/auth/session', () => ({ requireMember: h.guard }));
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn(async () => ({ invented: 'client' })) }));
vi.mock('@/lib/budget/month', () => ({ loadBudgetMonth: h.load }));
vi.mock('@/lib/budget/plans', () => ({ readPlanSummaries: async () => [{ year: 2027, status: 'approved' }] }));
vi.mock('@/lib/budget/year-totals', () => ({ readLineYearTotals: async () => new Map() }));
vi.mock('@/lib/month-lock/closed', () => ({ readClosures: h.closures }));
vi.mock('@/components/nav-link', () => ({ default: 'a' }));
vi.mock('@/components/navigation-provider', () => ({ useNavigate: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }), usePathname: () => '/miesiac/budzet', useSearchParams: () => new URLSearchParams() }));
// The header itself is drawn in the browser test; here only what the page tells it, and where it stands.
vi.mock('@/app/(app)/miesiac/budzet/month-row', () => ({
  PinnedBudgetHeader: (props: Record<string, unknown>) => {
    h.header.push(props);
    return createElement('header', { 'data-invented-header': '' });
  },
}));
vi.mock('@/app/(app)/miesiac/budzet/header', () => ({ BudgetHeader: () => null, BudgetMonthViewed: () => null }));
vi.mock('@/app/(app)/miesiac/budzet/create-plan', () => ({ CreatePlanButton: () => null, NextYearCard: () => null }));

const Page = (await import(process.env.FINHUB_F4_PAGE_COPY ?? '../../src/app/(app)/miesiac/budzet/page.tsx')).default as (props: {
  searchParams: Promise<Record<string, string>>;
}) => Promise<Parameters<typeof renderToStaticMarkup>[0]>;

// Today is 15 June 2027 (Warsaw): May is past, June current, July future.
const closure = (month: string, closedOn: string, closedBy: string) => ({ month, closedAt: `${month}-28T10:00:00Z`, closedOn, closedBy });
const MAY = closure('2027-05', '3.06', 'Invented Ewa');
const MARCH = closure('2027-03', '2.04', 'Ty');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2027-06-15T10:00:00Z'));
  vi.stubGlobal('React', { createElement });
  h.header.length = 0;
  h.guard.mockReset().mockResolvedValue(undefined);
  h.closures.mockReset();
  h.load.mockReset().mockResolvedValue(data(input()));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function render(month: string) {
  return renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ miesiac: month }) }));
}
const BANNER = /Miesiąc zamknięty/;

it('C1 closed month: the header is told it is closed and the banner with who, when and Odblokuj stands directly under the header', async () => {
  h.closures.mockResolvedValue([MAY, MARCH]);
  const html = await render('2027-05');
  expect(h.header.at(-1)).toMatchObject({ month: '2027-05', closed: true });
  // (c) the sheet marks every closed month, not only the one shown.
  expect([...(h.header.at(-1)!.closedMonths as string[])].sort()).toEqual(['2027-03', '2027-05']);
  // (b) the banner's text and its one button, in the banner's own words.
  expect(html).toContain('Miesiąc zamknięty 3.06 · Invented Ewa');
  expect(html).toMatch(/<button[^>]*>Odblokuj<\/button>/);
  // Directly under the header: the next element after the header is the banner, before every card.
  const after = html.slice(html.indexOf('data-invented-header'));
  const next = after.slice(after.indexOf('</header>') + '</header>'.length);
  expect(next.indexOf('Miesiąc zamknięty 3.06')).toBeGreaterThan(-1);
  expect(next.indexOf('Miesiąc zamknięty 3.06')).toBeLessThan(next.indexOf('aria-label="Podsumowanie"') === -1 ? Infinity : next.indexOf('aria-label="Podsumowanie"'));
  expect(next.slice(0, next.indexOf('Miesiąc zamknięty')).match(/<section|<a |<ul/g)).toBeNull();
  // Only one banner, the shown month's — not one per closed month as on Transakcje's stream.
  expect(html.match(/Miesiąc zamknięty/g)).toHaveLength(1);
});

it('C1 open past month beside closed ones: no padlock, no banner; the sheet still marks the closed months', async () => {
  h.closures.mockResolvedValue([MAY, MARCH]);
  const html = await render('2027-04');
  expect(h.header.at(-1)).toMatchObject({ month: '2027-04', closed: false });
  expect([...(h.header.at(-1)!.closedMonths as string[])].sort()).toEqual(['2027-03', '2027-05']);
  expect(html).not.toMatch(BANNER);
  expect(html).not.toMatch(/>Odblokuj</);
});

it('C1 no month closed at all: nothing closed is drawn and the sheet marks nothing', async () => {
  h.closures.mockResolvedValue([]);
  const html = await render('2027-05');
  expect(h.header.at(-1)).toMatchObject({ closed: false });
  expect(h.header.at(-1)!.closedMonths ?? []).toEqual([]);
  expect(html).not.toMatch(BANNER);
});

it('adversarial: a closed_months row for the current or a future month is not a closed month (closed only once past)', async () => {
  h.closures.mockResolvedValue([closure('2027-07', '1.06', 'Ty'), closure('2027-06', '1.06', 'Ty'), MAY]);
  for (const month of ['2027-06', '2027-07']) {
    const html = await render(month);
    expect(h.header.at(-1)).toMatchObject({ month, closed: false });
    expect(html).not.toMatch(BANNER);
    expect(h.header.at(-1)!.closedMonths).toEqual(['2027-05']);
  }
});

it('adversarial: the closures are read only after the member gate passes', async () => {
  h.guard.mockRejectedValue(new Error('refused invented outsider'));
  h.closures.mockResolvedValue([MAY]);
  await expect(render('2027-05')).rejects.toThrow('refused invented outsider');
  expect(h.closures).not.toHaveBeenCalled();
  expect(h.load).not.toHaveBeenCalled();
});
