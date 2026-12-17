import { NextResponse, type NextRequest } from "next/server";
import { isHouseholdMember, sessionStep } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";

// Where the guard sends a signed-in user who passed the password and the code but has no
// `household_members` row (AC4). A page cannot clear cookies, a route handler can, so the
// sign-out happens here and then lands on the message.
//
// It signs out only a session that really is a non-member. Any other visit, a member who
// typed the address, say, is sent on without being touched: a link must not be able to log
// a household member out.
export async function GET(request: NextRequest) {
  const isNonMember = (await sessionStep()) === "aal2" && !(await isHouseholdMember());

  if (!isNonMember) {
    return redirectTo("/", request);
  }

  const supabase = await createClient();
  await supabase.auth.signOut({ scope: "local" });
  return redirectTo("/brak-dostepu", request);
}

function redirectTo(pathname: string, request: NextRequest) {
  const target = request.nextUrl.clone();
  target.pathname = pathname;
  target.search = "";
  const response = NextResponse.redirect(target);
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
