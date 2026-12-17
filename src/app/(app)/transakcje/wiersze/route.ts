import { NextResponse, type NextRequest } from "next/server";
import { isHouseholdMember, sessionStep } from "@/lib/auth/session";
import { pageRequestOf } from "@/lib/transakcje/cursor";
import { paramsOf } from "@/lib/transakcje/query";
import { loadPage } from "@/lib/transakcje/stream";

// `GET /transakcje/wiersze?<the list's address>&<one form>`: rows of the list the screen shows, in
// the same parameters as the screen, plus exactly one of
//   - `po=<cursor>`: the page strictly older than the cursor (the last row the client holds);
//   - `przed=<cursor>`: the page strictly newer than the cursor (the first row it holds), the rows
//     closest to it, newest first;
//   - `kursor-od=<cursor>&kursor-do=<cursor>`: every row between the two, both included — what the
//     client re-reads after a refresh. Not `od`/`do`: those are the Kwota filter's bounds.
// Keyset paging (AC17): nothing is repeated and nothing skipped whatever was inserted meanwhile.
// The rows run across months (the stream, transaction list spec §4.2), or stay in one month in
// one-month mode (§4.3). A cursor is checked strictly before it reaches SQL (`cursor.ts`): any
// other form, a malformed cursor, or none, is a 400.
//
// `Server-Timing: total;dur=<ms>` carries the server's whole time for the request (task 3a, §5's
// 1.0 s threshold), and nothing else.
//
// A route handler is not covered by the `(app)` layout's guard, so it asks the same questions
// itself, and answers with a status where a page would redirect: a `fetch` cannot use a redirect
// to the login screen.
export async function GET(request: NextRequest) {
  const started = performance.now();
  const timed = (body: unknown, status = 200) =>
    NextResponse.json(body, {
      status,
      headers: { "Server-Timing": `total;dur=${(performance.now() - started).toFixed(1)}` },
    });

  if ((await sessionStep()) !== "aal2") {
    return timed({ error: "not signed in" }, 401);
  }
  if (!(await isHouseholdMember())) {
    return timed({ error: "no access" }, 403);
  }

  const search = request.nextUrl.searchParams;
  const form = pageRequestOf(search);
  if (form === null) {
    return timed({ error: "missing, repeated or malformed cursor" }, 400);
  }

  return timed(await loadPage(paramsOf(search), form, new Date()));
}
