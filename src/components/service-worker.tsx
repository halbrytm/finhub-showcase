"use client";

import { useEffect } from "react";

// Registers FinHub's service worker, `public/sw.js` (#148 P2: push → notification, tap → its screen),
// once per page load, from the app shell. `updateViaCache: "none"` makes the browser check the
// script itself on every update check, so a new worker is picked up on the next visit. The worker
// has no `fetch` handler: registering it changes nothing about how the app loads.
//
// A browser without service workers, or a registration that fails (a private window, an old iOS),
// leaves the app as it was; Powiadomienia then shows that notifications do not work here.

export const SERVICE_WORKER_URL = "/sw.js";

export function ServiceWorkerRegistration() {
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    navigator.serviceWorker
      .register(SERVICE_WORKER_URL, { scope: "/", updateViaCache: "none" })
      .catch(() => console.warn("powiadomienia: service worker registration failed"));
  }, []);
  return null;
}
