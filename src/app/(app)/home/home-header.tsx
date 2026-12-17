"use client";

import { IconGeometry } from "@/components/icons";

import { useRouter } from "next/navigation";
import { useEffect, useTransition } from "react";
import { trackAction } from "@/lib/usage/actions";

// Frame 01's header: the date, the sync line and the reload button.
//
// ↻ reloads Home from the database and starts no sync (spec S1, AC10): `router.refresh()` renders
// the server component again, which reads and calls `open_app()`; nothing here calls a sync.
//
// Coming back to the foreground does the same (spec §6.2, "every foreground"): an installed PWA is
// not reloaded when it is brought back, so without this the seen state would only move on a cold
// start. `visibilitychange` → visible, and `pageshow` for a page restored from the back-forward
// cache, which fires no visibility change.
export function HomeHeader({ date, sync }: { date: string; sync: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    // #229: the automatic refresh on coming back is not a tap, so it carries no tap context.
    const refresh = () => {
      trackAction("home_refreshed", { trigger: "return" }, {});
      startTransition(() => router.refresh());
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") refresh();
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) refresh();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [router]);

  return (
    <header className="flex items-start justify-between gap-3 pt-1">
      <div className="min-w-0">
        <h1 className="t-display text-ink">{date}</h1>
        <p data-testid="home-sync" className="t-small mt-1 text-ink-muted">
          {sync}
        </p>
      </div>
      <button
        type="button"
        aria-label="Odśwież"
        aria-busy={pending}
        disabled={pending}
        onClick={() => {
          trackAction("home_refreshed", { trigger: "button" });
          startTransition(() => router.refresh());
        }}
        className="press flex size-11 shrink-0 items-center justify-center rounded-full border border-line bg-surface text-ink focus-ring disabled:opacity-(--opacity-disabled)"
      >
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className={pending ? "animate-spin" : undefined}
          aria-hidden="true"
        >
          <IconGeometry name="refresh-cw" />
        </svg>
      </button>
    </header>
  );
}
