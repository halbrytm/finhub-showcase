import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { baselineDirectory, REPOSITORY } from './_support/standard-baseline';

describe('standard-baseline S2 external opt-in', () => {
  it('refuses unset, relative, repository, nested and normalized paths', () => {
    for (const value of ['', 'shots', '.', REPOSITORY, join(REPOSITORY, 'tests/new-shots'), `${REPOSITORY}/tests/../new-shots`]) {
      expect(baselineDirectory(value), value).toBeUndefined();
    }
  });
  it('allows an absolute external directory even before it exists', () => {
    expect(baselineDirectory('/tmp/finhub-invented-baseline/a/b')).toMatch(/\/finhub-invented-baseline\/a\/b$/);
  });
  it('refuses a symlink into the repo and its not-yet-existing children', () => {
    const root = mkdtempSync(join(tmpdir(), 'finhub-baseline-guard-'));
    try {
      symlinkSync(REPOSITORY, join(root, 'back'));
      expect(baselineDirectory(join(root, 'back'))).toBeUndefined();
      expect(baselineDirectory(join(root, 'back/tests/new/subdir'))).toBeUndefined();
      writeFileSync(join(root, 'file'), 'invented');
      expect(baselineDirectory(join(root, 'file'))).toBeUndefined();
      expect(baselineDirectory(join(root, 'file/child'))).toBeUndefined();
      mkdirSync(join(root, 'outside'));
      expect(baselineDirectory(join(root, 'outside'))).toBeTruthy();
    } finally { rmSync(root, { recursive:true, force:true }); }
  });
});
