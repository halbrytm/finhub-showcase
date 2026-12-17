import { redirect } from "next/navigation";
import { IconGeometry } from "@/components/icons";
import { pathForStep, sessionStep } from "@/lib/auth/session";
import { signOut } from "../../actions";
import { CodeForm } from "./code-form";

// The code frame (AC3): shown only to a session that passed the password and whose account has
// a verified TOTP factor. It shows no household data and asks nothing of the database.
export default async function CodePage() {
  const step = await sessionStep();
  if (step !== "needs-code") redirect(pathForStep(step) ?? "/");

  return (
    <main className="flex flex-col gap-4 px-7 pt-[120px] pb-10">
      <h1 className="t-display text-ink">Kod weryfikacyjny</h1>
      <p className="t-strong font-normal text-ink-muted">
        Wpisz 6 cyfr z aplikacji uwierzytelniającej.
      </p>
      <div aria-hidden="true" className="h-4" />
      <CodeForm />
      {/* A second form, so it signs out without submitting the code. */}
      <form action={signOut}>
        <button
          type="submit"
          className="press-text flex min-h-11 w-fit items-center gap-1 pr-3 t-field font-semibold text-ink"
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
        </button>
      </form>
    </main>
  );
}
