import { existsSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const BASELINE_NOW = '2026-11-08T07:30:00+01:00';
export const BASELINE_DAY = BASELINE_NOW.slice(0, 10);
export const BASELINE_MONTH = BASELINE_DAY.slice(0, 7);
export const REPOSITORY = realpathSync(fileURLToPath(new URL('../../../', import.meta.url)));

// Resolve existing ancestors too: a not-yet-created directory under a symlink into the repo is unsafe.
export function baselineDirectory(value = process.env.FINHUB_BASELINE_DIR): string | undefined {
  if (!value || !isAbsolute(value)) return;
  const tail: string[] = [];
  let parent = resolve(value);
  while (!existsSync(parent)) {
    tail.unshift(parent.slice(dirname(parent).length + (dirname(parent) === sep ? 0 : 1)));
    parent = dirname(parent);
  }
  if (!statSync(parent).isDirectory()) return;
  const target = join(realpathSync(parent), ...tail);
  const rel = relative(REPOSITORY, target);
  if (rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel))) return;
  return target;
}

let fixtureUuid = 0;

/** Freeze only fixture construction. Traffic waits and real local GoTrue TOTP keep their wall clock. */
export async function atBaselineTime<T>(work: () => Promise<T>): Promise<T> {
  const RealDate = Date;
  const realUUID = crypto.randomUUID;
  crypto.randomUUID = () => `00000000-0000-4000-8000-${String(++fixtureUuid).padStart(12, '0')}`;
  const instant = Date.parse(BASELINE_NOW);
  globalThis.Date = class extends RealDate {
    constructor(value?: string | number | Date) { super(value === undefined ? instant : value); }
    static now() { return instant; }
  } as DateConstructor;
  try { return await work(); } finally { globalThis.Date = RealDate; crypto.randomUUID = realUUID; }
}
