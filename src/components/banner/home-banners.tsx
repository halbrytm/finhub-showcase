"use client";

import { trackAction, useUsageError } from "@/lib/usage/actions";

import { IconGeometry } from "@/components/icons";
import Link from "@/components/nav-link";
import { useState, useTransition } from "react";
import type { ConsentBanner } from "@shared/health/labels.ts";
import type { OrderedBanner, SyncBanner } from "@shared/health/syncBanner.ts";
import { syncBannerDetail } from "@shared/health/syncScreens.ts";
import { dismissBanner, type DismissOutcome } from "./actions";

// The banners under Home's header (sync errors told apart, spec §4.2–§4.6). Which ones, in what order and with
// which words is decided by `composeBanners` in `_shared/health/syncScreens.ts`; this only draws them. Red
// banners (the schedule, a stale bank, a sync failure or limit) have no ×; a consent banner has "Odnów" (to
// Połączenia) and ×. A sync banner has two lines — a bold title and the detail — and, in the act tier, "Odnów".

const SAVE_FAILED = "Nie udało się ukryć komunikatu. Spróbuj ponownie.";

function testId(banner: OrderedBanner): string {
  switch (banner.kind) {
    case "schedule":
      return "banner-schedule";
    case "stale":
      return `banner-stale-${banner.connectionId}`;
    case "failure":
    case "limit":
      return `banner-sync-${banner.connectionId}`;
    case "consent":
      return `banner-${banner.bannerKey}`;
  }
}

function isSyncBanner(banner: OrderedBanner): banner is SyncBanner {
  return banner.kind === "failure" || banner.kind === "limit";
}

/** A failure or limit banner (frame values `.ai/design/sync-errors-2026-11-06/values.md`): red, no ×. */
function SyncBannerRow({ banner }: { banner: SyncBanner }) {
  return (
    <div
      data-testid={testId(banner)}
      data-banner-kind={banner.kind}
      data-banner-key={banner.connectionId}
      className="flex flex-col gap-[3px] rounded-card bg-alarm-soft px-3.5 py-3 text-alarm"
    >
      <p data-testid="banner-title" className="t-body font-bold">
        {banner.title}
      </p>
      <p data-testid="banner-detail" className="t-small">
        {syncBannerDetail(banner)}
      </p>
      {banner.act && (
        <Link
          href="/wiecej/polaczenia"
          data-testid="banner-renew"
          usage={{ name: "banner_action", props: { action: "renew", kind: "sync", level: banner.tier } }}
          className="press-text -mt-1 inline-flex min-h-11 w-fit items-center t-body font-semibold underline underline-offset-2"
        >
          Odnów
        </Link>
      )}
    </div>
  );
}

function ConsentBannerRow({ banner }: { banner: ConsentBanner }) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  useUsageError(error);

  function dismiss() {
    trackAction("banner_action", { action: "dismiss", kind: "consent", level: banner.level });
    setError(null);
    startTransition(async () => {
      let outcome: DismissOutcome;
      try {
        outcome = await dismissBanner({ bannerKey: banner.bannerKey, level: banner.level });
      } catch {
        outcome = { ok: false, error: SAVE_FAILED };
      }
      if (!outcome.ok) setError(outcome.error);
    });
  }

  return (
    <div
      data-testid={testId(banner)}
      data-banner-kind="consent"
      data-banner-key={banner.bannerKey}
      className="rounded-card bg-warning-bg px-3.5 py-3 text-warning-ink"
    >
      <div className="flex items-start gap-2">
        <p data-testid="banner-text" className="min-w-0 flex-1 t-body pt-0.5 font-medium">
          {banner.text}
        </p>
        <button
          type="button"
          data-testid="banner-dismiss"
          aria-label="Ukryj komunikat"
          aria-busy={pending}
          disabled={pending}
          onClick={dismiss}
          className="press -mt-1 -mr-2 flex size-11 shrink-0 items-center justify-center rounded-full focus-ring disabled:opacity-(--opacity-disabled)"
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <IconGeometry name="x" />
          </svg>
        </button>
      </div>
      <Link
        href="/wiecej/polaczenia"
        data-testid="banner-renew"
        usage={{ name: "banner_action", props: { action: "renew", kind: "consent", level: banner.level } }}
        className="press-text -mt-1 inline-flex min-h-11 items-center t-body font-semibold underline underline-offset-2"
      >
        Odnów
      </Link>
      {error !== null && (
        <p role="alert" data-testid="banner-error" className="t-small">
          {error}
        </p>
      )}
    </div>
  );
}

export function HomeBanners({ banners }: { banners: OrderedBanner[] }) {
  useUsageError(banners.some((banner) => banner.kind === "stale" || banner.kind === "schedule"), "sync_stale");
  // usage-events §2 (/pm-cpo 2026-11-06): a failure banner (the act tier included) and a limit banner each their own kind.
  useUsageError(banners.some((banner) => banner.kind === "failure"), "sync_failed");
  useUsageError(banners.some((banner) => banner.kind === "limit"), "sync_limit");
  if (banners.length === 0) return null;
  return (
    <div data-slot="home-banners" className="flex flex-col gap-2">
      {banners.map((banner) =>
        banner.kind === "consent" ? (
          <ConsentBannerRow key={banner.bannerKey} banner={banner} />
        ) : isSyncBanner(banner) ? (
          <SyncBannerRow key={testId(banner)} banner={banner} />
        ) : (
          <div
            key={testId(banner)}
            data-testid={testId(banner)}
            data-banner-kind={banner.kind}
            data-banner-key={banner.kind === "stale" ? banner.connectionId : "schedule"}
            className="rounded-card bg-alarm-soft px-3.5 py-3 text-alarm"
          >
            <p data-testid="banner-text" className="t-body font-semibold">
              {banner.text}
            </p>
          </div>
        ),
      )}
    </div>
  );
}
