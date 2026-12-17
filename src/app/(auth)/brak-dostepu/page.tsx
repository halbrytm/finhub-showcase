import Link from "next/link";
import { IconGeometry } from "@/components/icons";

// AC4: a signed-in user with no household membership row. By the time this renders they have
// been signed out (see ./wyloguj/route.ts) and were shown no household data, and nothing here
// asks for any. Open to anyone, since it says nothing about anyone.
export default function NoAccessPage() {
  return (
    <main className="flex flex-col gap-4 px-7 pt-[120px] pb-10">
      <h1 className="t-display text-ink">Brak dostępu do tego gospodarstwa</h1>
      <Link
        href="/login"
        className="press-text flex min-h-11 w-fit items-center gap-1 self-start pr-3 t-field font-semibold text-ink"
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
        Wróć do logowania
      </Link>
    </main>
  );
}
