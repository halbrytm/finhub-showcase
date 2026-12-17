"use client";

import { useEffect } from "react";

/**
 * Sets `data-hydrated` on `<html>` once React has hydrated the page, so a screen test can wait for
 * the moment a server-rendered button starts answering taps (e2e audit 2026-10-13, cause 3). The
 * app has no Suspense boundary, so the whole tree hydrates in one pass and this effect, a sibling
 * after the page, runs after every child's. Client navigations render interactive at once.
 */
export function HydratedMarker() {
  useEffect(() => {
    document.documentElement.dataset.hydrated = "1";
  }, []);
  return null;
}
