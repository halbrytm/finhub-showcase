import type { ReactNode } from "react";
import { LoadingGlint } from "@/components/loading-glint";
import { NavigationProvider } from "@/components/navigation-provider";
import { ServiceWorkerRegistration } from "@/components/service-worker";
import { TabBar } from "@/components/tab-bar";
import { TouchActive } from "@/components/touch-active";

// Everything a signed-in member sees: one 390 pt design column, centred on wider
// screens, with the tab bar pinned to its bottom edge. The login screens live outside
// the `(app)` group and so have no tab bar.
//
// Layout only, no session check: `(app)/layout.tsx` guards it, and `not-found.tsx` renders
// it bare so that an installed PWA is never left without a way out of a dead URL.
//
// `NavigationProvider` is what a tap answers with while the server works (package 1 task 1b): the
// tapped tab's highlight and the loading glint. The glint sits beside the shell, not inside it, because
// the category screen hides the shell (`display: none`) and a navigation can start from there.
//
// `TouchActive` is the one document-level touch listener that makes `:active` (the pressed state,
// spec §4.7) fire on iOS Safari; every screen and component under the shell relies on it.
//
// `ServiceWorkerRegistration` registers `public/sw.js` once per page load (#148 P2, push notifications).
export function AppShell({ children }: { children: ReactNode }) {
  return (
    <NavigationProvider>
      <div data-app-shell="" className="mx-auto min-h-dvh w-full max-w-[390px] pt-[var(--top-band)] pb-[calc(var(--spacing-tab-bar)+env(safe-area-inset-bottom)+var(--selection-room,0px))]">
        <TouchActive />
        <ServiceWorkerRegistration />
        {children}
        <TabBar />
      </div>
      <LoadingGlint />
    </NavigationProvider>
  );
}
