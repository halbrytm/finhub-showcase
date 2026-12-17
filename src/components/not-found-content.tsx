import { IconGeometry } from "@/components/icons";
import Link from "@/components/nav-link";

// The body of the app's not-found page, with no shell around it. The root `not-found.tsx` puts it
// in the app shell; a route inside `(app)`, whose layout already has the shell, uses it bare.
export function NotFoundContent() {
  return (
    <main className="px-4 pt-1 pb-[18px]">
      <h1 className="t-display text-ink">Nie ma takiej strony</h1>
      <Link
        href="/transakcje"
        className="press-text mt-3 flex min-h-11 w-fit items-center gap-1 pr-3 t-field font-semibold text-ink"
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
        Wróć do Transakcji
      </Link>
    </main>
  );
}
