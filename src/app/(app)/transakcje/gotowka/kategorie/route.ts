import { NextResponse } from "next/server";
import { isHouseholdMember, sessionStep } from "@/lib/auth/session";
import { loadCashChoices } from "@/lib/transakcje/cash";

// `GET /transakcje/gotowka/kategorie`: what the category drawer opened from the cash sheet needs
// (spec §4.6: "picked with the same drawer, no memory toggle") — the active categories and the six
// most used. A cash entry that does not exist yet has no transaction id, which is what
// `GET /transakcje/kategorie` is keyed by, so this is the same data without one. A read, so a GET,
// and not a Server Action: it never waits behind a write.
//
// A route handler is not covered by the `(app)` layout's guard, so it asks the same questions
// itself, and answers with a status where a page would redirect (see `kategorie/route.ts`).
export async function GET() {
  if ((await sessionStep()) !== "aal2") {
    return NextResponse.json({ error: "not signed in" }, { status: 401 });
  }
  if (!(await isHouseholdMember())) {
    return NextResponse.json({ error: "no access" }, { status: 403 });
  }
  return NextResponse.json(await loadCashChoices(new Date()));
}
