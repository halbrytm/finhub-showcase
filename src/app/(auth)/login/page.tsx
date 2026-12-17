import { redirect } from "next/navigation";
import { pathForStep, sessionStep } from "@/lib/auth/session";
import { LoginForm } from "./login-form";

// The login frame (AC1, AC2). Someone who already has a session is not shown it: they
// continue from wherever the sign-in sequence stands.
export default async function LoginPage() {
  const step = await sessionStep();
  if (step !== "anonymous") redirect(pathForStep(step) ?? "/");

  return (
    <main className="flex flex-col gap-4 px-7 pt-[120px] pb-10">
      <h1 className="t-hero text-ink">FinHub</h1>
      <p className="t-strong font-normal text-ink-muted">Finanse domowe Maćka i Ewy</p>
      <div aria-hidden="true" className="h-6" />
      <LoginForm />
      <p className="t-caption text-ink-muted">
        Konta zakłada właściciel. Nie ma rejestracji. Po zalogowaniu telefon pamięta sesję do
        „Wyloguj”.
      </p>
    </main>
  );
}
