"use client";

import { Button } from "@/components/standard/button";
import { currentScreen, trackAction } from "@/lib/usage/actions";

// The screen an error boundary shows (#173): one line naming what the person can see, and a way to
// ask again. `transakcje/error.tsx` is the original; the boundaries over the other signed-in routes
// and over the root layout reuse it. `reload` adds a quieter second action that does a full page
// reload, for the failure a re-render cannot cure: an old client left open across a deploy asks for
// scripts and Server Actions that no longer exist.
export function ErrorScreen({
  message,
  onRetry,
  reload = false,
}: {
  message: string;
  onRetry: () => void;
  reload?: boolean;
}) {
  return (
    <main className="flex flex-col items-center gap-3 px-4 pt-10 pb-[18px] text-center">
      <p role="alert" className="t-strong font-semibold text-ink">
        {message}
      </p>
      <Button
        variant="secondary"
        size="small"
        onClick={() => {
          trackAction("retry_tapped", { screen: currentScreen(), kind: "error_screen" });
          onRetry();
        }}
      >
        Spróbuj ponownie
      </Button>
      {reload && (
        <Button
          variant="text"
          onClick={() => {
            trackAction("retry_tapped", { screen: currentScreen(), kind: "error_screen" });
            window.location.reload();
          }}
        >
          Odśwież aplikację
        </Button>
      )}
    </main>
  );
}
