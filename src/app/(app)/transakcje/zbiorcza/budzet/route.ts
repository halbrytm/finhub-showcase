import { NextResponse, type NextRequest } from "next/server";
import { isHouseholdMember, sessionStep } from "@/lib/auth/session";
import { loadBulkBudget } from "@/lib/budget/pin-picker";
import { createClient } from "@/lib/supabase/server";
import { goneAmong } from "@/lib/transakcje/bulk-drawer";
import { MAX_BULK_IDS } from "@shared/transactions/bulk-limit.ts";

// `POST /transakcje/zbiorcza/budzet`: what the bulk drawer's „Pozycja” and „Jednorazowe” modes need
// for the rows in the body, `{ "ids": [...] }` (E3, spec §4.10, frame B8): each row's state, the sides
// of the plans they touch and the items a pin can go to — so the drawer names every skip reason before
// saving. A read beside `../route.ts`, and for the same reasons a POST route handler, not an action;
// it asks the gate's questions itself, as that one does.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(request: NextRequest) {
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

  const data = await loadBulkBudget(await createClient(), ids as string[], new Date());
  // A row that is no longer visible is named, so the screen can drop it from the selection (F24).
  if (data === null) {
    return NextResponse.json({ error: "no such transaction", gone: await goneAmong(ids as string[]) }, { status: 404 });
  }
  return NextResponse.json(data);
}
