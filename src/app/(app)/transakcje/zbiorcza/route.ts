import { NextResponse, type NextRequest } from "next/server";
import { isHouseholdMember, sessionStep } from "@/lib/auth/session";
import { goneAmong, loadBulkDrawer } from "@/lib/transakcje/bulk-drawer";
import { paramsOf, parseListQuery } from "@/lib/transakcje/query";
import { MAX_BULK_IDS } from "@shared/transactions/bulk-limit.ts";

// `POST /transakcje/zbiorcza?miesiac=…`: what the bulk category drawer needs to draw itself for the
// rows in the body, `{ "ids": [...] }` (spec §4.5): the rows with their categories, how many have
// one, how many merchants they come from, and the categories to pick from. A read, so a route
// handler and not a Server Action — Next runs actions one at a time, and opening the drawer must
// never wait behind a pick — but a POST, not a GET: a selection can be hundreds of ids, and 36
// characters each is more than a URL is allowed.
//
// A route handler is not covered by the `(app)` layout's guard, so it asks the same questions
// itself, and answers with a status where a page would redirect (see `wiersze/route.ts`).
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Home's selection can hold rows of several months, and says which in `months`; Transakcje's does
// not, and the address names its one month. A handful of months is all Home's "new" rows can span.
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const MAX_MONTHS = 36;

export async function POST(request: NextRequest) {
  // The gate's two questions go out together (#114's form, `requireMember`), and are still decided in
  // order: the session step first — a revoked session can still pass `is_household_member()` — and an
  // error of the membership call is held until the step has passed.
  const member = isHouseholdMember();
  member.catch(() => {});
  if ((await sessionStep()) !== "aal2") {
    return NextResponse.json({ error: "not signed in" }, { status: 401 });
  }
  if (!(await member)) {
    return NextResponse.json({ error: "no access" }, { status: 403 });
  }

  const body: unknown = await request.json().catch(() => null);
  const ids = (body as { ids?: unknown } | null)?.ids;
  if (
    !Array.isArray(ids) ||
    ids.length === 0 ||
    ids.length > MAX_BULK_IDS ||
    !ids.every((id) => typeof id === "string" && UUID.test(id))
  ) {
    return NextResponse.json({ error: "missing or malformed ids" }, { status: 400 });
  }

  const months = (body as { months?: unknown }).months;
  if (
    months !== undefined &&
    (!Array.isArray(months) ||
      months.length > MAX_MONTHS ||
      !months.every((month) => typeof month === "string" && MONTH.test(month)))
  ) {
    return NextResponse.json({ error: "malformed months" }, { status: 400 });
  }

  const now = new Date();
  const query = parseListQuery(paramsOf(request.nextUrl.searchParams), now);
  const drawer = await loadBulkDrawer(
    query.month,
    ids as string[],
    now,
    months === undefined ? null : (months as string[]),
  );
  // A row that is no longer visible is named, so the screen can drop it from the selection (F24).
  if (drawer === null) {
    return NextResponse.json({ error: "no such transaction", gone: await goneAmong(ids as string[]) }, { status: 404 });
  }
  return NextResponse.json(drawer);
}
