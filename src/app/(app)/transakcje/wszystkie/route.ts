import { NextResponse, type NextRequest } from "next/server";
import { isHouseholdMember, sessionStep } from "@/lib/auth/session";
import { paramsOf } from "@/lib/transakcje/query";
import { loadMatching } from "@/lib/transakcje/stream";

// `GET /transakcje/wszystkie?<the list's address>`: `{ ids, months }` — the ids of every row the list
// shows under its search and filters (package 6, AC9, „Zaznacz wszystkie"), across the stream, or the
// one month in one-month mode (§4.3), and the months they are in, so the bulk drawer (`zbiorcza`,
// which accepts `months`) can read them. The same read as the search line's count (`loadMatching`,
// beside `loadSearchSummary`), so the selection is the set the count states. The server answers, not
// the client, for the reason `bez-kategorii/route.ts` gives: the client holds only the pages it has
// loaded. A route handler is not covered by the `(app)` layout's guard, so it asks the same questions
// itself (see `wiersze/route.ts`).
export async function GET(request: NextRequest) {
  if ((await sessionStep()) !== "aal2") {
    return NextResponse.json({ error: "not signed in" }, { status: 401 });
  }
  if (!(await isHouseholdMember())) {
    return NextResponse.json({ error: "no access" }, { status: 403 });
  }

  return NextResponse.json(await loadMatching(paramsOf(request.nextUrl.searchParams), new Date()));
}
