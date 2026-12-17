"use client";

import { ErrorScreen } from "@/components/error-screen";
import { useUsageError } from "@/lib/usage/actions";

// The boundary over every route of this group that has no boundary of its own (#173). Without it a
// client-side throw blanks the whole app with no way out but force-quitting it. `retry` re-fetches and
// re-renders; „Odśwież aplikację” reloads the page, for an old client left open across a deploy.
export default function GroupError({ retry }: { error: unknown; retry: () => void }) {
  useUsageError(true, "load");
  return <ErrorScreen message="Coś poszło nie tak" onRetry={retry} reload />;
}
