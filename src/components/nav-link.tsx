"use client";

import { trackAction } from "@/lib/usage/actions";
import type { EventName } from "@shared/usage/catalogue.ts";
import Link, { useLinkStatus } from "next/link";
import { useEffect, useId, type ComponentProps } from "react";
import { useNavigationActions } from "@/components/navigation-provider";

// `next/link` with the loading glint (package 1 task 1b): a tap on it that waits on the server shows
// the glint, and nothing else about the link changes. Every `<Link>` in the app shell is this one.
// The reporter renders no element, so the link's markup, layout and prefetching are Next's own.
//
// `useLinkStatus` is for the last-clicked link only, which is what "last tap wins" needs; Next sets it
// idle when the navigation ends, whether it succeeded, failed or was superseded.
//
// A tap that navigates also tells the provider at once (`noteLinkNavigation`, #118): `useLinkStatus`
// reaches the provider only after a render and an effect, and until then the stream's month follow
// would still rewrite the address and lose the navigation. Next calls `onNavigate` only for a tap it
// turns into a client-side navigation (not a modified click, a download or an external address); a
// caller's own `onNavigate` runs first, and one that prevents the navigation leaves nothing noted.
export default function NavLink({ children, onNavigate, usage, ...props }: ComponentProps<typeof Link> & { usage?: { name: EventName; props: Record<string, unknown> } }) {
  const actions = useNavigationActions();
  return (
    <Link
      {...props}
      onNavigate={(event) => {
        let prevented = false;
        onNavigate?.({
          preventDefault: () => {
            prevented = true;
            event.preventDefault();
          },
        });
        if (!prevented) {
          actions?.noteLinkNavigation(Object.hasOwn(props, "data-back") ? "back" : "link");
          if (usage) trackAction(usage.name, usage.props);
        }
      }}
    >
      {children}
      <PendingReporter />
    </Link>
  );
}

function PendingReporter() {
  const { pending } = useLinkStatus();
  const actions = useNavigationActions();
  const id = useId();
  const report = actions?.reportLink;

  useEffect(() => {
    if (!pending || report === undefined) return;
    report(id, true);
    return () => report(id, false);
  }, [pending, report, id]);

  return null;
}
