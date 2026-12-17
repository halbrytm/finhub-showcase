/**
 * CZĘŚCI §7 Routes and AC18: the address the picker and „Nowa pozycja z tej transakcji” come back to opens the part's
 * panel (`otworz={part uuid | reszta}`), keeps an honoured `wroc`, and follows nothing else. Pure; invented ids.
 */
import { expect, it } from 'vitest';
import { OPEN_REMAINDER, detailsAddress, detailsOpenPart, detailsReturn } from '../../src/lib/transakcje/details-return.ts';

const id = '11111111-1111-4111-8111-111111111111';
const part = '22222222-2222-4222-8222-222222222222';

it('AC18: otworz names a part uuid or „reszta”, nothing else', () => {
  expect(OPEN_REMAINDER).toBe('reszta');
  for (const ok of [part, 'reszta', part.toUpperCase()]) expect(detailsOpenPart(ok)).toBe(ok);
  for (const bad of [null, undefined, '', 'RESZTA ', 'x', `${part}&wroc=//evil`, '../podziel', '1']) expect(detailsOpenPart(bad)).toBeNull();
});

it('AC18: the return address carries otworz and wroc when both are given, each alone when one is, and neither when none', () => {
  const wroc = '/transakcje?miesiac=2026-11';
  const read = (href: string) => { const u = new URL(href, 'http://invented.local'); return { path: u.pathname, otworz: u.searchParams.get('otworz'), wroc: u.searchParams.get('wroc'), edycja: u.searchParams.get('edycja') }; };
  expect(read(detailsAddress(id, wroc, part))).toEqual({ path: `/transakcje/${id}`, otworz: part, wroc, edycja: null });
  expect(read(detailsAddress(id, null, OPEN_REMAINDER))).toEqual({ path: `/transakcje/${id}`, otworz: 'reszta', wroc: null, edycja: null });
  expect(read(detailsAddress(id, wroc, null))).toEqual({ path: `/transakcje/${id}`, otworz: null, wroc, edycja: null });
  expect(detailsAddress(id, null, null)).toBe(`/transakcje/${id}`);
  // A value that is not a part is dropped, not passed on.
  expect(read(detailsAddress(id, null, 'not-a-part')).otworz).toBeNull();
});

it('AC77: the wroc the /podziel redirect keeps is only an honoured one', () => {
  for (const ok of ['/', '/transakcje?miesiac=2026-11&q=x', '/miesiac', '/miesiac/budzet?rok=2026']) expect(detailsReturn(ok)?.href).toBe(ok);
  for (const bad of ['//evil.invalid', 'https://evil.invalid/', '/transakcje/abc/podziel', 'javascript:alert(1)']) expect(detailsReturn(bad)).toBeNull();
});
