import { NextResponse, type NextRequest } from "next/server";
import { isHouseholdMember, sessionStep } from "@/lib/auth/session";
import { paramsOf } from "@/lib/transakcje/query";
import { loadUncategorised } from "@/lib/transakcje/stream";

// `GET /transakcje/bez-kategorii?<the list's address>`: `{ ids, months }` — the ids of every
// uncategorised row the list shows under its search and filters (spec §4.9, "Wszystkie bez
// kategorii"), across the stream, or the one month in one-month mode (§4.3), and the months they are
// in, so the bulk drawer (`zbiorcza`, which accepts `months`) can read them. The server answers, not
// the client, because the client holds only the rows it has paged in and the selection must reach
// the ones it has not.
//
// It is the screen's own filters with "Bez kategorii" switched on, so the button selects exactly
// the rows that filter would show (`isUncategorised`, AC11). A route handler is not covered by the
// `(app)` layout's guard, so it asks the same questions itself (see `wiersze/route.ts`).
export async function GET(request: NextRequest) {
  if ((await sessionStep()) !== "aal2") {
    return NextResponse.json({ error: "not signed in" }, { status: 401 });
  }
  if (!(await isHouseholdMember())) {
    return NextResponse.json({ error: "no access" }, { status: 403 });
  }

  return NextResponse.json(await loadUncategorised(paramsOf(request.nextUrl.searchParams), new Date()));
}
