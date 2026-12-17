import { expect, it } from 'vitest';
import { buildMiesiac } from '@/lib/miesiac/view';
import type { MonthData } from '@/lib/transakcje/data';

it('Miesiąc provider address bounds select-all to the shown month, not the whole stream', () => {
  const empty: MonthData = { rows: [], pendingIds: [], newIds: [], accounts: [], categories: [] };
  const view = buildMiesiac({ month: empty, previous: empty, closed: false, connections: [], manualItems: [], uploadedAccounts: [], gapCount: 0 }, '2026-01', new Date('2026-02-15T12:00:00Z'));
  const params = new URLSearchParams(view.query);
  expect(params.get('miesiac')).toBe('2026-01');
  expect(params.get('zakres')).toBe('miesiac');
});
