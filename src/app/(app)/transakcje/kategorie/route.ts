import { NextResponse, type NextRequest } from "next/server";
import { isHouseholdMember, sessionStep } from "@/lib/auth/session";
import { loadDrawer } from "@/lib/transakcje/drawer";

// `GET /transakcje/kategorie?transakcja=<id>`: what the category drawer needs to draw itself for
// one transaction (spec §4.4) — its current category, the active categories, the six most used
// and the state of the "Zapamiętaj sprzedawcę" toggle. A read, so a GET, and not a Server Action:
// Next runs actions one at a time, and opening the drawer must never wait behind a pick.
//
// A route handler is not covered by the `(app)` layout's guard, so it asks the same questions
// itself, and answers with a status where a page would redirect (see `wiersze/route.ts`).
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(request: NextRequest) {
  if ((await sessionStep()) !== "aal2") {
    return NextResponse.json({ error: "not signed in" }, { status: 401 });
  }
  if (!(await isHouseholdMember())) {
    return NextResponse.json({ error: "no access" }, { status: 403 });
  }

  const transactionId = request.nextUrl.searchParams.get("transakcja");
  if (transactionId === null || !UUID.test(transactionId)) {
    return NextResponse.json({ error: "missing or malformed transaction" }, { status: 400 });
  }

  const drawer = await loadDrawer(transactionId, new Date());
  if (drawer === null) return NextResponse.json({ error: "no such transaction" }, { status: 404 });
  return NextResponse.json(drawer);
}
