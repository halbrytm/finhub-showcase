// Standard adoption step 0.1 — static checks over src/ for AC4, AC6 and AC7, written from the criteria's words
// (.ai/specs/2026-11-08-finhub-standard-adoption.md). The computed focus ring itself is in
// tests/e2e/standard-foundation.spec.ts.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '../..');
const SRC = join(ROOT, 'src');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : /\.(tsx?|css)$/.test(name) ? [path] : [];
  });
}
const ALL = files(SRC).map((path) => ({ path: relative(ROOT, path), text: readFileSync(path, 'utf8') }));
const GLOBALS = readFileSync(join(SRC, 'app/globals.css'), 'utf8');

// The token block: every `--name: #hex;` declared in globals.css's @theme / :root blocks.
const TOKEN_HEX = new Set(
  [...GLOBALS.matchAll(/--[\w-]+:\s*(#[0-9a-fA-F]{3,8})\s*;/g)].map((m) => m[1]!.toLowerCase()),
);
const EXEMPT_FILES = new Set(['src/app/icon.tsx', 'src/app/apple-icon.tsx']);

function withoutTokenBlock(path: string, text: string): string {
  if (path !== 'src/app/globals.css') return text;
  return text.replace(/^\s*--[\w-]+:\s*#[0-9a-fA-F]{3,8}\s*;.*$/gm, '');
}
function withoutThemeColor(path: string, text: string): string {
  return path === 'src/app/layout.tsx' ? text.replace(/themeColor[^\n]*/g, '') : text;
}
function code(text: string): string {
  // Comments may name a former literal („was #A93425”); AC4 is about values drawn.
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

describe('AC4 hex literals equal to a token, #A93425 and #eae5d8, are tokens', () => {
  it('reads a token block (guard against a vacuous pass)', () => {
    expect(TOKEN_HEX.size).toBeGreaterThan(20);
    expect(TOKEN_HEX.has('#a3342a')).toBe(true);
  });

  it('no file under src/ draws #A93425 or #eae5d8', () => {
    const hits = ALL.filter(({ path, text }) => !EXEMPT_FILES.has(path) && /#(a93425|eae5d8)\b/i.test(code(text)))
      .map(({ path }) => path);
    expect(hits).toEqual([]);
  });

  it('no file under src/ draws a hex literal equal to a token value (exempt: token block, icon images, themeColor)', () => {
    const hits: string[] = [];
    for (const { path, text } of ALL) {
      if (EXEMPT_FILES.has(path)) continue;
      const body = code(withoutThemeColor(path, withoutTokenBlock(path, text)));
      for (const m of body.matchAll(/#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b/g)) {
        if (TOKEN_HEX.has(m[0].toLowerCase())) hits.push(`${path}: ${m[0]}`);
      }
    }
    expect(hits).toEqual([]);
  });
});

describe('AC6 the focus ring is defined once', () => {
  it('globals.css defines a 2 px accent outline at 2 px offset, and toast-action on the toast ground', () => {
    const rule = GLOBALS.match(/\.focus-ring:focus-visible[^{]*\{([^}]*)\}/);
    expect(rule, 'a .focus-ring:focus-visible rule').not.toBeNull();
    expect(rule![1]).toMatch(/outline:\s*2px solid var\(--focus-ring-color,\s*var\(--color-accent\)\)/);
    expect(rule![1]).toMatch(/outline-offset:\s*2px/);
    expect(GLOBALS).toMatch(/\.focus-ring-toast\s*\{[^}]*--focus-ring-color:\s*var\(--color-toast-action\)/);
  });

  it('no other file defines its own focus-ring class string', () => {
    const hits = ALL.filter(({ path, text }) => path !== 'src/app/globals.css'
      && /focus-visible:(outline|ring)|focus-within:(outline|ring)|FOCUS_RING\s*=/.test(code(text)))
      .map(({ path }) => path);
    expect(hits).toEqual([]);
  });
});

describe('AC7 every accent-filled button uses press-accent', () => {
  it('every className with bg-accent on a <button> or button-like link also carries press-accent', () => {
    const misses: string[] = [];
    for (const { path, text } of ALL.filter(({ path }) => path.endsWith('.tsx'))) {
      for (const m of text.matchAll(/<(button|a|Link)\b[^>]*?className=\{?[`"]([^`"]*)[`"]/g)) {
        const cls = m[2]!.split(/\s+/);
        if (cls.includes('bg-accent') && !cls.includes('press-accent')) misses.push(`${path}: ${m[2]!.slice(0, 80)}`);
      }
    }
    expect(misses).toEqual([]);
  });

  it('the named misses now carry press-accent', () => {
    for (const path of [
      'src/app/(plan)/plan/[rok]/plan-dialog.tsx',
      'src/app/(plan)/plan/[rok]/plan-grid.tsx',
      'src/components/budget-item/item-form.tsx',
      'src/app/(app)/miesiac/budzet/header.tsx',
      'src/components/budget-item/month-sheet.tsx',
    ]) {
      const text = readFileSync(join(ROOT, path), 'utf8');
      // Standard wave B (AC50): a named miss may now be the Button primitive, whose primary (accent-filled) look
      // carries press-accent itself; then the file holds no bare accent fill without it (the test above) and uses
      // the primitive's primary variant (no `variant=` or `variant="primary"` on at least one Button).
      if (text.includes('press-accent')) continue;
      expect(text, `${path}: neither press-accent nor the Button primitive`).toMatch(/from "@\/components\/standard\/button"/);
      expect(text, `${path}: no primary Button`).toMatch(/<Button\b(?![^>]*\bvariant="(?!primary")[^"]*")[^>]*>/);
    }
    const button = readFileSync(join(SRC, 'components/standard/button.tsx'), 'utf8');
    const primary = /primary:\s*"([^"]*)"/.exec(button)?.[1]?.split(/\s+/) ?? [];
    expect(primary, 'the Button primitive\'s primary look').toEqual(expect.arrayContaining(['bg-accent', 'press-accent']));
  });
});
