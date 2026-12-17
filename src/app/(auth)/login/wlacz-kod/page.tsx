import { redirect } from "next/navigation";
import { pathForStep, sessionStep } from "@/lib/auth/session";
import { Enrolment } from "./enrolment";

// The enrolment frame (AC3a): shown to a session that passed the password and whose account
// has no verified TOTP factor yet. The factor itself is created by the browser after the page
// loads (see Enrolment), not here.
export default async function EnrolmentPage() {
  const step = await sessionStep();
  if (step !== "needs-enrolment") redirect(pathForStep(step) ?? "/");

  return (
    <main className="flex flex-col gap-3.5 px-6 pt-[72px] pb-8">
      <Enrolment />
    </main>
  );
}
