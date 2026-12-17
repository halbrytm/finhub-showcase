import { IconGeometry } from "@/components/icons";
import Link from "@/components/nav-link";
import { requireMember } from "@/lib/auth/session";
import { loadCategories } from "@/lib/categories/data";
import { CategoryList } from "./category-list";

// Kategorie (job 4 step 1.2, spec §4.1, frame 16). Reads under the member's own session
// (`@/lib/categories/data`); the order and every word come from `_shared/categories/`.

export default async function Page() {
  await requireMember();
  const { month, year, entries } = await loadCategories();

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
      <h1 className="t-title font-bold text-ink">Kategorie</h1>
      <CategoryList entries={entries} month={month} year={year} />
    </main>
  );
}
