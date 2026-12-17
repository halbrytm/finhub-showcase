"use client";

import { ErrorScreen } from "@/components/error-screen";
import { useUsageError } from "@/lib/usage/actions";
import "./globals.css";

// A throw in the root layout itself (#173). This file replaces the layout while it is shown, so it
// brings its own <html> and <body>; `globals.css` is imported here for the colour tokens and utilities
// (the root layout's font and the shell around the page are not available).
export default function GlobalError({ retry }: { error: unknown; retry: () => void }) {
  useUsageError(true, "load");
  return (
    <html lang="pl">
      <body className="bg-canvas font-sans text-ink antialiased tabular-nums">
        <ErrorScreen message="Coś poszło nie tak" onRetry={retry} reload />
      </body>
    </html>
  );
}
