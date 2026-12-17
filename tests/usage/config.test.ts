import { afterEach, expect, it, vi } from 'vitest';
afterEach(() => vi.unstubAllEnvs());
it('build version uses seven commit characters or dev and keeps slash ingestion paths intact', async () => {
  vi.stubEnv('VERCEL_GIT_COMMIT_SHA', 'abcdef0123456789abcdef0123456789abcdef01');
  vi.resetModules();
  const configured = (await import('../../next.config')).default;
  expect(configured.env?.FINHUB_APP_VERSION).toBe('abcdef0');
  expect(configured.skipTrailingSlashRedirect).toBe(true);
  vi.stubEnv('VERCEL_GIT_COMMIT_SHA', '');
  vi.resetModules();
  expect((await import('../../next.config')).default.env?.FINHUB_APP_VERSION).toBe('dev');
});
