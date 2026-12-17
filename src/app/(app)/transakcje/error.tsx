"use client";

import { ErrorScreen } from "@/components/error-screen";
import { useUsageError } from "@/lib/usage/actions";

// Shown when the month cannot be read (spec §8: Supabase unreachable on open). There is no cached
// data and no offline mode, so the only honest thing to offer is asking again. Any failure of the
// load lands here, not only a network one; the message names what the person can see, not the cause.
export default function TransactionsError({ retry }: { error: Error; retry: () => void }) {
  useUsageError(true, "load");
  return <ErrorScreen message="Brak połączenia z serwerem" onRetry={retry} />;
}
