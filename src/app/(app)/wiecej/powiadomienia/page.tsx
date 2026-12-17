import { IconGeometry } from "@/components/icons";
import Link from "@/components/nav-link";
import { requireMember } from "@/lib/auth/session";
import { readMySettings } from "@/lib/notifications/manage";
import { createClient } from "@/lib/supabase/server";
import { NotificationsScreen } from "./notifications-screen";

// Więcej → Powiadomienia (#148 P2; spec .ai/specs/2026-10-24-push-notifications.md §4.1; frames N1a
// `bFVty`, N1b `dWxOz`, N1c `jW351`). The page reads the member's own settings — their row, or AC8's
// defaults, both from the database (`my_notification_settings()`) — and hands them to the client
// component, which asks the browser about this device and draws the block on top. The back link and
// the title follow Połączenia.

export default async function Page() {
  await requireMember();
  const settings = await readMySettings(await createClient());

  return (
    <main className="px-4 pt-1 pb-6">
      <Link
        href="/wiecej"
        data-back
        className="press-text flex w-fit items-center gap-1 py-2 pr-3 t-field font-semibold text-ink"
      >
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <IconGeometry name="chevron-left" />
        </svg>
        Więcej
      </Link>
      <h1 className="t-title font-bold text-ink">Powiadomienia</h1>
      <NotificationsScreen initial={settings} />
    </main>
  );
}
