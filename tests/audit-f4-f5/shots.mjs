/** #186/#187 frame shots (brief .ai/review/audit-f4-f5.md): runs screens.shots.spec.ts `-g audit-f4-f5` with
 * FINHUB_SHOT_DIR set to the brief's directory, so the scenario can be run as one command. `node tests/audit-f4-f5/shots.mjs` */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
const root = process.cwd();
const out = join(root, '.ai/design/shots-f4-f5');
mkdirSync(out, { recursive: true });
const result = spawnSync(join(root, 'node_modules/.bin/playwright'), ['test', 'tests/e2e/screens.shots.spec.ts', '-g', 'audit-f4-f5', '--project', 'webkit-iphone'], { cwd: root, env: { ...process.env, FINHUB_SHOT_DIR: out }, stdio: 'inherit', timeout: 540000 });
process.exit(result.status ?? 1);
