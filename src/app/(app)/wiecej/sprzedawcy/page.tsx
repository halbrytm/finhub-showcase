import { IconGeometry } from "@/components/icons";
import Link from "@/components/nav-link";
import { requireMember } from "@/lib/auth/session";
import { loadSprzedawcy } from "@/lib/sprzedawcy/data";
import { SprzedawcyList } from "./sprzedawcy-list";

// Sprzedawcy (job 4 step 2.2, spec §4.2, frame 17). Reads under the member's own session
// (`@/lib/sprzedawcy/data`); the rows, the chips and every word come from `_shared/categories/`.

export default async function Page() {
  await requireMember();
  const { rows, choices } = await loadSprzedawcy();

  return (
    <main className="px-4 pt-1 pb-[18px]">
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
      <h1 className="t-title font-bold text-ink">Sprzedawcy</h1>
      <SprzedawcyList rows={rows} choices={choices} />
    </main>
  );
}
