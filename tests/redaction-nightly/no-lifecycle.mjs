// Pure CLI verification needs no local Supabase bootstrap. npm --ignore-scripts skips
// pretest; do not let that runner-only setting change the npm-install hook test.
// Imported by NODE_OPTIONS, not by application code or the test configuration.
if (process.argv[1]?.includes('/vitest/')) {
  delete process.env.npm_config_ignore_scripts;
}
