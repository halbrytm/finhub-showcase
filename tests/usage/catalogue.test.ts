import { describe, expect, it } from 'vitest';
import { EVENTS } from '../../supabase/functions/_shared/usage/catalogue.ts';
import { sanitize } from '../../supabase/functions/_shared/usage/sanitize.ts';
import { ACTION, ENUMS, NAVIGATION, PRIVATE_STRINGS, VALID, validProps } from './contract';

describe('A1/A2 catalogue from approved §0/§2', () => {
  // #229 (justified change, verifier 2026-11-06): §2 „Added 2026-11-06 — full coverage” adds 24 events (home 4, list 4,
  // budget month 3, plan grid 4, Więcej 8, generic 1); CZĘŚCI 2026-11-09 adds part_removed_with_comment.
  // Counted independently from §2's 58 bold event declarations plus the inline budget_suggestion_jumped;
  // compared as a set, since §2's order is not the catalogue's.
  it('contains precisely the 59 events independently counted in §2: the 34 before #229 (19 + savings_chart, savings_position_opened, savings_action + #146 notifications_enable, notification_setting_changed, plus two E1, two E3, one E2, the E4 grid-filled and the E5 plan-approved budget events, plus package 6 select_all_used and budget_item_realised, and HM4 #230 row_swiped) and the 24 of „Added 2026-11-06”, plus CZĘŚCI part_removed_with_comment', () => {
    expect(Object.keys(VALID)).toHaveLength(59);
    expect([...Object.keys(EVENTS)].sort()).toEqual([...Object.keys(VALID)].sort());
  });
  for (const name of Object.keys(VALID)) {
    it(`${name}: preserves valid properties and drops unknown properties`, () => {
      const props = validProps(name);
      expect(sanitize(name, { ...props, amount_minor: 12345, $set: { name: 'private' }, $ip: '192.0.2.1', distinct_id: 'private' })).toEqual(props);
    });
    it(`${name}: rejects free text in every string/list property, invalid types and inherited properties`, () => {
      for (const [key, value] of Object.entries(validProps(name))) {
        for (const invalid of [...PRIVATE_STRINGS, null, {}, undefined, ...(typeof value === 'number' ? [-1, 0.1, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1, '100'] : typeof value === 'boolean' ? [0, 1, 'true'] : [12345, true])]) {
          expect(sanitize(name, { [key]: invalid }), `${name}.${key}: ${String(invalid)}`).toEqual({});
        }
        if (Array.isArray(value)) expect(sanitize(name, { [key]: ['konto', 'private merchant'] })).toEqual({});
      }
      expect(sanitize(name, Object.create(validProps(name)))).toEqual({});
      for (const empty of [null, undefined, 1, '', []]) expect(sanitize(name, empty)).toEqual({});
    });
    it(`${name}: accepts every approved enum and ergonomics value; rejects unknown values`, () => {
      const enums = { ...ENUMS[name], ...(NAVIGATION.includes(name) ? {} : { scrolled_before: ['0', '1-200', '201-600', '600+'], tap_zone: ['top', 'middle', 'bottom'] }) };
      for (const [key, values] of Object.entries(enums)) {
        for (const value of values) expect(sanitize(name, { [key]: value })).toEqual({ [key]: value });
        expect(sanitize(name, { [key]: 'NOT_APPROVED' })).toEqual({});
      }
      if (NAVIGATION.includes(name)) expect(sanitize(name, ACTION)).toEqual(name === 'screen_viewed' ? { scrolled_before: ACTION.scrolled_before } : {});
    });
  }
  it('rejects unknown and prototype event names', () => {
    for (const name of ['tab_retap', 'not_an_event', '$pageview', '$identify', '__proto__', 'constructor', 'toString', '']) expect(sanitize(name, {})).toBeNull();
  });
  it('only accepts approved filter kinds and detaches arrays', () => {
    const kinds = ['kierunek', 'konto', 'kategoria', 'kwota', 'komentarz', 'bez_kategorii', 'wlasne'];
    expect(sanitize('filters_closed', { kinds })).toEqual({ kinds });
    const result = sanitize('filters_closed', { kinds });
    kinds.push('private');
    expect(result?.kinds).not.toContain('private');
    expect(sanitize('filters_closed', { kinds })).toEqual({});
    expect(sanitize('filters_closed', { kinds: [] })).toEqual({ kinds: [] });
    expect(sanitize('repeated_tap', { target: 'Invented text', screen: '/transakcje' })).toEqual({ screen: '/transakcje' });
  });
  it('§0 count properties never travel as raw integers', () => {
    expect(sanitize('filters_closed', { active_after: 12345 })).toEqual({});
    expect(sanitize('search_settled', { filters_active: 12345 })).toEqual({});
  });
});

// Task 22, owner-approved #142/#143 additions. Values here come from §0/§2.
it('#142: re-tap accepts each scroll bucket and the new via, never raw scroll coordinates', () => {
  for (const scrolled_before of ['0', '1-200', '201-600', '600+']) {
    const props = { screen: '/transakcje', via: 'tab_retap', scrolled_before };
    expect(sanitize('screen_viewed', props)).toEqual(props);
  }
  for (const scrolled_before of [0, 150, 601, '601', 'private comment']) {
    expect(sanitize('screen_viewed', { scrolled_before })).toEqual({});
  }
});
it('#143: cash_rename and cash flow comment flags survive sanitization without content', () => {
  expect(sanitize('detail_action', { action: 'cash_rename', name: 'Private rename' })).toEqual({ action: 'cash_rename' });
  for (const flow of ['cash_new', 'cash_edit']) for (const outcome of ['saved', 'abandoned']) {
    for (const with_comment of [false, true]) {
      const props = { flow, outcome, with_comment };
      expect(sanitize('flow_ended', { ...props, comment: 'Private comment' })).toEqual(props);
    }
  }
  for (const with_comment of [0, 1, 'true', 'false', null, 'Private comment']) {
    expect(sanitize('flow_ended', { with_comment })).toEqual({});
  }
});
