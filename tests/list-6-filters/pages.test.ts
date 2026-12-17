import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ member: vi.fn(), client: vi.fn(), choices: vi.fn(), accounts: vi.fn(), closed: vi.fn() }));
vi.mock('@/lib/auth/session', () => ({ requireMember: mocks.member }));
vi.mock('@/lib/supabase/server', () => ({ createClient: mocks.client }));
vi.mock('@/lib/transakcje/category-choices', () => ({ readCategoryChoices: mocks.choices }));
vi.mock('@/lib/transakcje/data', () => ({ loadChoices: mocks.accounts }));
vi.mock('@/lib/month-lock/closed', () => ({ readMonthClosed: mocks.closed }));
import FiltersPage from '@/app/(app)/transakcje/filtry/page';
import PickerPage from '@/app/(app)/transakcje/filtry/kategorie/page';

// Route wrappers may invoke only the established readers; any direct DML/client operation fails.
// Reader internals are covered by their existing suites, not replaced with a second implementation.
describe('AC22 route read-only and membership boundary', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.member.mockResolvedValue({});
    mocks.client.mockResolvedValue(new Proxy({}, { get: (_, property) => { if (property === 'then') return undefined; throw Error(`Unexpected client operation: ${String(property)}`); } }));
    mocks.choices.mockResolvedValue({ categories: [], frequent: [], nameOf: new Map() });
    mocks.accounts.mockResolvedValue({ accounts: [] });
    mocks.closed.mockResolvedValue(false);
  });
  for (const [name, Page] of [['filters', FiltersPage], ['picker', PickerPage]] as const) {
    it(`${name} requires membership before any data access`, async () => {
      mocks.member.mockRejectedValue(Error('Brak dostępu'));
      await expect(Page({ searchParams: Promise.resolve({}) })).rejects.toThrow('Brak dostępu');
      expect(mocks.client).not.toHaveBeenCalled();
      expect(mocks.choices).not.toHaveBeenCalled();
      expect(mocks.accounts).not.toHaveBeenCalled();
    });
    it(`${name} uses only readers and passes repeated category ids to the screen`, async () => {
      const result = await Page({ searchParams: Promise.resolve({ miesiac: '2026-10', kategoria: ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'] }) });
      expect(mocks.member).toHaveBeenCalledOnce();
      expect(mocks.choices).toHaveBeenCalledOnce();
      expect(result.props.initial.filters.categories).toEqual(['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222']);
    });
  }
});

it('AC22 actual category-choice reader performs only SELECT chains and never accesses merchant-memory tables', async () => {
  const actual = await vi.importActual<typeof import('@/lib/transakcje/category-choices')>('@/lib/transakcje/category-choices');
  const calls: string[] = [];
  const today = new Date().toISOString().slice(0, 10);
  const categories = [{ id: 'invented-category', name: 'Invented category', active: true, is_own_transfer: false, color_group: 'neutral' }];
  const transactions = [{ category_id: 'invented-category', transaction_date_resolved: today }];
  function builder(table: string): object {
    const readMethods = new Set(['select', 'or', 'not', 'gte', 'lte', 'order', 'range']);
    return new Proxy({}, { get: (_, prop) => {
      if (prop === 'then') {
        const response = Promise.resolve({ data: table === 'categories' ? categories : transactions, error: null });
        return response.then.bind(response);
      }
      if (!readMethods.has(String(prop))) throw Error(`Not a read: ${String(prop)}`);
      return () => { calls.push(`${table}.${String(prop)}`); return builder(table); };
    } });
  }
  const client = { from: (table: string) => {
    expect(['categories', 'transactions']).toContain(table);
    calls.push(`from:${table}`);
    return builder(table);
  } } as unknown as Parameters<typeof actual.readCategoryChoices>[0];
  const result = await actual.readCategoryChoices(client, new Date());
  expect(result.categories.map(c => c.id)).toEqual(['invented-category']);
  expect(result.frequent).toEqual(['invented-category']);
  expect(calls).toContain('categories.select');
  expect(calls).toContain('transactions.select');
});
