// Thin wrapper: I/O only. Everything worth testing lives in _shared, where
// Vitest can reach it without a Deno runtime. See docs/decisions.md, 2026-09-18.
import { describeRuntime } from "../_shared/smoke.ts";

Deno.serve(() =>
  new Response(describeRuntime(new Date()), {
    headers: { "content-type": "text/plain; charset=utf-8" },
  })
);
