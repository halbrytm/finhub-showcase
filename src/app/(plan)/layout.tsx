import { Suspense, type ReactNode } from "react";
import { LoadingGlint } from "@/components/loading-glint";
import { NavigationProvider } from "@/components/navigation-provider";
import { TouchActive } from "@/components/touch-active";
import { requireMember } from "@/lib/auth/session";
import { UsageMount } from "@/lib/usage/mount";
import { usagePerson } from "@/lib/usage/person";

// The planning screen's own route group (spec §4.9, Q6; task E4): a wide layout, because the 390 pt
// column lives only in `(app)`'s layout and that layout is not changed (AC59). The same guard as
// `(app)`: nothing here renders for anyone but a household member who has passed the TOTP step, and
// every page calls `requireMember()` too, because a layout is not re-rendered on client navigation.
//
// The same providers as `(app)`'s shell, minus the column and the tab bar: the navigation provider
// (a tap's loading glint, and `screen_viewed`), the touch listener that makes `:active` fire on iOS,
// and `UsageMount` (#120). The way back to the app is the screen's own „← FinHub” (frame W1 `V2QGC`).
export default async function PlanLayout({ children }: { children: ReactNode }) {
  await requireMember();
  return (
    <>
      <NavigationProvider>
        <TouchActive />
        {children}
        <LoadingGlint />
      </NavigationProvider>
      <Suspense fallback={null}>
        <UsageMount person={usagePerson()} />
      </Suspense>
    </>
  );
}
