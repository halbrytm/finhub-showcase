/** R1/R2 SPOZA PLANU through the real assembler, screen builder and page markup. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { data, input, row } from '../budget-e1/fixtures.ts';
const h = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock('@/lib/auth/session', () => ({ requireMember: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));
vi.mock('@/lib/budget/month', () => ({ loadBudgetMonth: h.load }));
vi.mock('@/lib/budget/plans', () => ({ readPlanSummaries: async () => [{ year: 2027, status: 'approved' }] }));
vi.mock('@/lib/budget/year-totals', () => ({ readLineYearTotals: async () => new Map() }));
// #186 (audit F4): the page reads closed_months for the padlock and banner; no month closed here (tests/audit-f4-f5).
vi.mock('@/lib/month-lock/closed', () => ({ readClosures: async () => [] }));
// …and wraps itself in the category drawer provider (for the banner's „Odblokuj”), which asks for the app router.
vi.mock('@/components/navigation-provider', () => ({ useNavigate: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }), usePathname: () => '/miesiac/budzet', useSearchParams: () => new URLSearchParams() }));
vi.mock('@/components/nav-link', () => ({ default: 'a' }));
vi.mock('@/app/(app)/miesiac/budzet/header', () => ({ BudgetHeader: () => null, BudgetMonthViewed: () => null }));
vi.mock('@/app/(app)/miesiac/budzet/create-plan', () => ({ CreatePlanButton: () => null, NextYearCard: () => null }));
const Page = (await import(process.env.FINHUB_AUDIT_PAGE_COPY ?? '../../src/app/(app)/miesiac/budzet/page.tsx')).default as typeof import('../../src/app/(app)/miesiac/budzet/page.tsx').default;
beforeEach(() => vi.stubGlobal('React', { createElement }));
afterEach(() => vi.unstubAllGlobals());
it('R1 R2 outside-plan pending inflow grey with accessible hourglass; booked inflow ink without marker', async () => {
  const i = input();
  i.monthData.rows = [row('hold', 12345, 'CRDT', { categoryId: 'c5', merchantDisplay: 'Invented hold' }), row('booked', 23456, 'CRDT', { categoryId: 'c5', merchantDisplay: 'Invented booked' })];
  i.monthData.pendingIds = ['hold'];
  i.flags = ['hold', 'booked'].map(transaction_id => ({ transaction_id, part: null }));
  h.load.mockResolvedValue(data(i));
  const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ miesiac: '2027-06' }) }));
  for (const [id, pending] of [['hold', true], ['booked', false]] as const) {
    const rendered = [...html.matchAll(/<li[\s\S]*?<\/li>/g)].map(m => m[0]).find(x => x.includes(`/transakcje/${id}?`));
    expect(rendered).toBeDefined();
    expect(rendered).not.toContain('text-accent');
    if (pending) {
      expect(rendered).toContain('<span class="sr-only"> oczekuje na zaksięgowanie</span>');
      expect(rendered).toMatch(/text-ink-muted[^>]*>\+123 zł/);
      expect(rendered).toContain('<path d="M6 2h12"');
    } else {
      expect(rendered).not.toContain('oczekuje na zaksięgowanie');
      expect(rendered).not.toContain('M6 2h12');
      expect(rendered).toMatch(/\btext-ink\b[^>]*>\+235 zł/);
    }
  }
});
