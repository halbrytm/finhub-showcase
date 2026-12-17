import { readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect, it } from 'vitest';
import { routeTemplate, ROUTE_TEMPLATES } from '../../supabase/functions/_shared/usage/routes.ts';
import { countBucket, scrollBucket, searchLengthBucket, hoursBucket } from '../../supabase/functions/_shared/usage/buckets.ts';
import { appVersion } from '../../supabase/functions/_shared/usage/sanitize.ts';
import { UUID } from './contract';

it('A3: route list covers exactly the real signed-in screens', () => {
  // #212 N3: the signed-in screens are the pages of both (app) and (plan) (was: (app) only).
  function pages(root: string, dir = root): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? pages(root, join(dir, entry.name)) : entry.name === 'page.tsx' ? [relative(root, dir) ? `/${relative(root, dir)}` : '/'] : []);
  }
  expect([...ROUTE_TEMPLATES].sort()).toEqual([...pages('src/app/(app)'), ...pages('src/app/(plan)')].sort());
});
it('A3: templates strip ids, queries and fragments, static routes beat dynamic routes', () => {
  for (const route of ROUTE_TEMPLATES) {
    const path = route.replace('[id]', UUID);
    expect(routeTemplate(`${path}?q=secret&konto=${UUID}#private`)).toBe(route);
    expect(routeTemplate(path === '/' ? '/' : `${path}/`)).toBe(route);
  }
  for (const path of ['/unknown/private', '/login', '/transakcje//private', '//evil.example/x', 'https://evil.example/x', '', `/secret/${UUID}`]) expect(routeTemplate(path)).toBe('other');
});
it('A4: count boundaries', () => {
  for (const [input, output] of [[0, '0'], [1, '1'], [2, '2-5'], [5, '2-5'], [6, '6-20'], [20, '6-20'], [21, '21+']] as const) expect(countBucket(input)).toBe(output);
});
it('A4: scroll boundaries', () => {
  for (const [input, output] of [[0, '0'], [1, '1-200'], [200, '1-200'], [201, '201-600'], [600, '201-600'], [601, '600+']] as const) expect(scrollBucket(input)).toBe(output);
});
it('A4: nonempty search-length boundaries', () => {
  for (const [input, output] of [[0, null], [1, '1'], [2, '2-3'], [3, '2-3'], [4, '4-8'], [8, '4-8'], [9, '9+']] as const) expect(searchLengthBucket(input)).toBe(output);
});
it('A4: hours boundaries', () => {
  for (const [input, output] of [[0, '<1'], [0.999, '<1'], [1, '1-6'], [5.999, '1-6'], [6, '6-24'], [23.999, '6-24'], [24, '24+']] as const) expect(hoursBucket(input)).toBe(output);
});
it('A4: negative and nonfinite values never become buckets', () => {
  for (const fn of [countBucket, scrollBucket, searchLengthBucket, hoursBucket]) for (const value of [-1, -0.1, NaN, Infinity, -Infinity]) expect(fn(value)).toBeNull();
  for (const fn of [countBucket, searchLengthBucket]) for (const value of [0.5, Number.MAX_SAFE_INTEGER + 1]) expect(fn(value)).toBeNull();
});
it('version accepts only short SHA or development fallback', () => {
  expect(appVersion('abcdef0')).toBe('abcdef0');
  for (const value of [undefined, '', UUID, 'BIEDRONKA 1234', 'abcdef01', 'dev']) expect(appVersion(value)).toBe('dev');
});
