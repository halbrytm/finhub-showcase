"use server";

import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { signInErrorMessage } from "@shared/auth/signInError.ts";

// What a form under `(auth)` gets back when it did not redirect. `email` is echoed so a wrong
// password does not empty the field; nothing secret is ever returned.
export type FormState = { error?: string; email?: string };

// The only failure copy the frames give (AC2, and the code screens).
const WRONG_CREDENTIALS = "Nieprawidłowy e-mail lub hasło";
const WRONG_CODE = "Nieprawidłowy kod";

const digitsOnly = (value: FormDataEntryValue | null) => String(value ?? "").replace(/\D/g, "");

// Password step (AC1-AC3a). A refusal from GoTrue shows the one message the frame has, unless it
// is a rate limit or an outage (`signInErrorMessage`, card #62): none of the three says whether
// the e-mail exists.
export async function signIn(_previous: FormState, formData: FormData): Promise<FormState> {
  const email = String(formData.get("email") ?? "").trim();
  const password = String(formData.get("password") ?? "");
  if (!email || !password) return { error: WRONG_CREDENTIALS, email };

  const supabase = await createClient();
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) return { error: signInErrorMessage(error, WRONG_CREDENTIALS), email };
  if (!data.user) return { error: WRONG_CREDENTIALS, email };

  // The password alone gives an `aal1` session. Whether it goes on to the code or to enrolment
  // depends on the account holding a verified factor, which GoTrue reports on the user.
  const hasVerifiedFactor = data.user.factors?.some((factor) => factor.status === "verified");
  redirect(hasVerifiedFactor ? "/login/kod" : "/login/wlacz-kod");
}

// TOTP step for an account that already has a verified factor (AC3).
export async function verifyCode(_previous: FormState, formData: FormData): Promise<FormState> {
  const code = digitsOnly(formData.get("code"));

  const supabase = await createClient();
  const { data, error: listError } = await supabase.auth.mfa.listFactors();
  if (listError) redirect("/login"); // no session
  const factor = data.totp[0];
  if (!factor) redirect("/login/wlacz-kod");

  if (code.length !== 6) return { error: WRONG_CODE };
  const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: factor.id, code });
  if (error) return { error: signInErrorMessage(error, WRONG_CODE) };

  // The session is `aal2` from here. Membership is checked by the page this lands on.
  redirect("/");
}

// What the enrolment screen shows. `secret`, `uri` and `qrCode` go to the browser in this
// action's response body, once, and nowhere else: never a URL, a query string or a log line.
export type EnrolmentStart =
  | { factorId: string; secret: string; uri: string; qrCode: string }
  | { failed: true };

// Starts enrolment for a signed-in account with no verified factor (AC3a). An abandoned,
// still unverified factor from an earlier visit is removed first and a fresh one created, so
// reloading the screen never fails and never leaves two live secrets behind.
export async function startEnrolment(): Promise<EnrolmentStart> {
  const supabase = await createClient();
  const { data, error: listError } = await supabase.auth.mfa.listFactors();
  if (listError) redirect("/login"); // no session
  // A verified factor closes enrolment: adding another must go through the code step.
  if (data.totp.length > 0) redirect("/login/kod");

  for (const factor of data.all) {
    if (factor.factor_type === "totp" && factor.status === "unverified") {
      await supabase.auth.mfa.unenroll({ factorId: factor.id });
    }
  }

  // `issuer` is what the authenticator app shows as the account's name.
  const { data: enrolled, error } = await supabase.auth.mfa.enroll({
    factorType: "totp",
    issuer: "FinHub",
  });
  if (error || !enrolled) return { failed: true };

  return {
    factorId: enrolled.id,
    secret: enrolled.totp.secret,
    uri: enrolled.totp.uri,
    qrCode: enrolled.totp.qr_code,
  };
}

// The first code of a freshly enrolled factor: verifies it, and the factor becomes the
// account's verified one (AC3a).
export async function verifyEnrolment(
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const factorId = String(formData.get("factorId") ?? "");
  const code = digitsOnly(formData.get("code"));
  if (!factorId || code.length !== 6) return { error: WRONG_CODE };

  const supabase = await createClient();
  const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId, code });
  if (error) return { error: signInErrorMessage(error, WRONG_CODE) };

  redirect("/");
}

// "Wyloguj" and "‹ Wróć do logowania". Ends this device's session only: the account may be
// open on another phone, and the default scope would end that one too.
export async function signOut() {
  const supabase = await createClient();
  await supabase.auth.signOut({ scope: "local" });
  redirect("/login");
}
