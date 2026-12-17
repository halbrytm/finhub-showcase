/**
 * #148 P2 — `/sw.js` is not run through the session proxy (a worker script answered with a redirect
 * to /login fails to register, and the browser re-fetches it for updates with or without a session),
 * while everything next to it still is. Next's own matcher evaluator; no session is read.
 */
import { expect, it, vi } from "vitest";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";

vi.mock("../../src/lib/supabase/proxy", () => ({ refreshSession: vi.fn(() => { throw new Error("Session must not be read"); }) }));

it("the matcher excludes /sw.js exactly, and still covers every lookalike and the new screen", async () => {
  const { config } = await import("../../src/proxy");
  expect(unstable_doesMiddlewareMatch({ config, url: "/sw.js" })).toBe(false);
  for (const url of ["/sw.js/", "/sw.js/x", "/sw.json", "/sw.jsx", "/swjs", "/sw-js", "/sw.js.map", "/xsw.js", "/a/sw.js",
    "/wiecej/powiadomienia", "/wiecej", "/", "/transakcje"]) {
    expect(unstable_doesMiddlewareMatch({ config, url }), url).toBe(true);
  }
});
