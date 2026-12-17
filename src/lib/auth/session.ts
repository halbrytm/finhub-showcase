import { redirect } from "next/navigation";
import { cache } from "react";
import { timed } from "@/lib/timing/request";
import { createClient } from "@/lib/supabase/server";

// Where a request stands in the sign-in sequence: password, then the TOTP step, then the
// membership check (spec §4.1, AC1-AC4). The order is deliberate: `is_household_member()` needs
// an `aal2` session (AC3b), so membership can only be decided after the code, and a non-member
// therefore passes password and code before being told there is no access. (`requireMember` asks
// both at once, and decides in this order.)
export type SessionStep =
  | "anonymous" // no valid session
  | "needs-code" // password passed, the account has a verified TOTP factor
  | "needs-enrolment" // password passed, the account has no verified TOTP factor yet
  | "aal2"; // the TOTP step passed; membership is not yet known

// Where each step below `aal2` continues.
const STEP_PATH: Record<Exclude<SessionStep, "aal2">, string> = {
  anonymous: "/login",
  "needs-code": "/login/kod",
  "needs-enrolment": "/login/wlacz-kod",
};

// The route a request must move to, or null when it is already past the TOTP step.
export function pathForStep(step: SessionStep): string | null {
  return step === "aal2" ? null : STEP_PATH[step];
}

// Memoised for one request, so a layout and the page under it ask GoTrue once.
//
// Never trusts the cookie alone. `getSession()` only reads the cookie; the token's own claims
// are then checked by GoTrue (`getAuthenticatorAssuranceLevel(jwt)` calls `/user` with it), so a
// revoked or deleted session is refused here even while its JWT has not yet expired.
export const sessionStep = cache(async (): Promise<SessionStep> => {
  const supabase = await timed("session.createClient", createClient);
  const {
    data: { session },
  } = await timed("session.getSession", () => supabase.auth.getSession());
  if (!session) return "anonymous";

  const { data, error } = await timed("session.aal", () =>
    supabase.auth.mfa.getAuthenticatorAssuranceLevel(session.access_token),
  );
  if (error || !data) {
    // An outage is not a sign-out: only a refusal from GoTrue means the session is gone.
    if (error?.name === "AuthRetryableFetchError" || (error?.status ?? 0) >= 500) throw error;
    return "anonymous";
  }

  if (data.currentLevel === "aal2") return "aal2";
  return data.nextLevel === "aal2" ? "needs-code" : "needs-enrolment";
});

// Whether the signed-in `aal2` user has a `household_members` row. Asked of the database's own
// predicate, the one every RLS policy reads, rather than by selecting the row here.
export const isHouseholdMember = cache(async (): Promise<boolean> => {
  const supabase = await timed("member.createClient", createClient);
  // `async` so that the query builder (a thenable) is awaited once, by the wrapper's promise.
  const { data, error } = await timed("member.rpc", async () => supabase.rpc("is_household_member"));
  // A failed call is not "not a member": that would sign a member out during an outage.
  if (error) throw error;
  return data === true;
});

// The guard every `(app)` page and layout calls before it renders anything of the household.
// Each page must call it itself: a layout is not re-rendered on client navigation, so a guard
// only there would run once per visit and not once per screen.
//
// The two questions go out together, so the gate costs one round trip, not two (#114); the answer
// is still decided in the order above. The session step decides first: `is_household_member()`
// answers from the token's claims, so a session revoked elsewhere whose aal2 token has not expired
// reads `true` there, and only GoTrue (`sessionStep`) refuses it. An error of the membership call
// must not pre-empt that either — an aal1 member during a PostgREST hiccup still goes to the code
// screen — so it is held until the step has passed.
export async function requireMember(): Promise<void> {
  const member = isHouseholdMember();
  member.catch(() => {}); // an error here must not pre-empt the session redirect
  const step = await sessionStep(); // decided first: a revoked session can still pass is_household_member()
  const path = pathForStep(step);
  if (path) redirect(path);
  if (!(await member)) redirect("/brak-dostepu/wyloguj");
}
