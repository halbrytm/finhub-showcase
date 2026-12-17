import { Suspense, type ReactNode } from "react";
import { AppShell } from "@/components/app-shell";
import { BalanceUndoProvider } from "@/components/balance-undo";
import { requireMember } from "@/lib/auth/session";
import { timed } from "@/lib/timing/request";
import { UsageMount } from "@/lib/usage/mount";
import { usagePerson } from "@/lib/usage/person";

// Nothing under `(app)` renders for anyone but a household member who has passed the TOTP
// step (AC1, AC3, AC4). A layout is not re-rendered on client navigation, so every page under
// it calls `requireMember()` too; this is the backstop for a page that forgets.
//
// `UsageMount` starts usage events (#120) with the member's profile name. The name is read after
// the guard and not awaited here: it streams in behind its own Suspense boundary, so no screen
// waits for it.
//
// `BalanceUndoProvider` holds the Cofnij toast of a manual balance's save, edit and delete. It sits here, above
// the shell, because a save leaves the item screen for another page and a layout outlives that navigation.
export default async function AppLayout({ children }: { children: ReactNode }) {
  await timed("layout.requireMember", requireMember);
  return (
    <>
      <BalanceUndoProvider>
        <AppShell>{children}</AppShell>
      </BalanceUndoProvider>
      <Suspense fallback={null}>
        <UsageMount person={usagePerson()} />
      </Suspense>
    </>
  );
}
