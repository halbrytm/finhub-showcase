import { describe, expect, it, vi } from 'vitest';
import { searchLineOf } from '@/lib/transakcje/search-line';
import { followOffsetPx } from '@/app/(app)/transakcje/pinned-bar';

describe('list 5 summary display: server figures are never recalculated', () => {
  it('AC24: whole history count and signed formatted sum are verbatim', () => {
    expect(searchLineOf({ count: 65, text: '−65,00 zł' }, null)).toBe('65 transakcji w całej historii · −65,00 zł');
    expect(searchLineOf({ count: 2, text: '—' }, null)).toBe('2 transakcje w całej historii · —');
    expect(searchLineOf({ count: 0, text: '0,00 zł' }, null)).toBe('0 transakcji w całej historii · 0,00 zł');
  });
  it('one-month uses Polish locative and preserves the supplied figure', () => {
    expect(searchLineOf({ count: 4, text: '+123,45 zł' }, '2026-09')).toBe('4 transakcje we wrześniu · +123,45 zł');
    expect(searchLineOf({ count: 1, text: '—' }, '2026-02')).toBe('1 transakcja w lutym · —');
  });
  it('AC9: follow reads actual bar bottom including a safe area, not hardcoded height', () => {
    vi.stubGlobal('document', { querySelector: () => ({ getBoundingClientRect: () => ({ bottom: 92 }) }) });
    try { expect(followOffsetPx()).toBe(92); } finally { vi.unstubAllGlobals(); }
  });
});
