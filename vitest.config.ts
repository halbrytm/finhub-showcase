import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // The app's own aliases (tsconfig.json "paths"), so a test can import a `src/lib` module.
  resolve: {
    alias: {
      "@shared": fileURLToPath(new URL("./supabase/functions/_shared", import.meta.url)),
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    // Vitest 5 enables this by default; retain Vitest 4's beforeAll mock history.
    clearMocks: false,
    // Domain logic lives in supabase/functions/_shared so that one copy serves
    // both runtimes: Deno in the Edge Function, Node here. See docs/decisions.md,
    // 2026-09-18. Tests live next to nothing — they are collected from tests/.
    include: ["tests/**/*.test.ts"],
    environment: "node",
    // One live Postgres, shared by every test file. Vitest runs files in
    // parallel by default, so a file that commits rows and a file that
    // reads a table globally will sometimes see each other — and the
    // end-to-end sync tests cannot be scoped out of it, because the sync
    // itself reads `bank_connections` globally, exactly as it will in
    // production. That produced intermittent failures in tests that were
    // correct (2026-09-19): a caller-check test seeing 3 accesses instead
    // of 0, a foreign connection id appearing in another test's run
    // outcomes.
    //
    // Files therefore run one at a time. The whole suite takes a few
    // seconds either way, and a suite that fails at random is worse than a
    // slow one: it teaches everyone to re-run it until it passes, which is
    // the habit that makes a real failure invisible.
    fileParallelism: false,
    // Setup and cleanup hooks talk to that one Postgres too; 10 s (Vitest's default) was missed once by a plain
    // cleanup of a few rows under a full run (tests/iskra-1/push.test.ts afterAll, 2026-10-30), which #217's
    // ship-check turns into a refused push. Same reasoning as above: slow beats random.
    hookTimeout: 30_000,
  },
});
