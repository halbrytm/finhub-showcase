// The one place that says which `transactions` rows a member's list, total, count, selection,
// checklist or merchant memory may see (job 5, spec §6 "No view"). Not a database view: the RLS
// suite asserts `public` has none (S6). Every read of `transactions` that feeds any of those goes
// through `visibleTransactions`, so widening the rule later is a change in this one function.
//
// From step 2.1: a booked row, or a card hold that is still pending (`status = 'BOOK' or
// hold_state = 'pending'`). A paired or expired hold is invisible everywhere (AC12). The same
// predicate sits inside the job 1 RPCs that read `transactions`: `pick_category` and `undo_pick`
// (`supabase/migrations/20261001150000_visibility_pending_holds.sql`, which replaced the
// booked-only version of `20261001140000_visibility_in_job1_rpcs.sql`).
//
// The filter is one PostgREST `or`. A second `.or(...)` a caller adds is a second `or` query
// parameter, and PostgREST ANDs separate top-level parameters, so it narrows this one and cannot
// widen it. The list's stream adds them (`stream.ts`: the keyset, a range's far end, cash among
// several accounts); each narrows. The same filter applies to a read through
// `search_transactions`, which returns the table's own rows and decides nothing about visibility.

// The Supabase filter builder's type is generic over the whole schema, and checking it against a
// structural constraint overflows the compiler ("excessively deep"), so the parameter is only
// `object`: every call site passes the builder `.select(...)` returned, and gets the same builder
// back with its chain intact.
interface Filterable {
  or(filters: string): unknown;
}

/** Narrows a `from("transactions").select(...)` builder to the rows a member may see. */
export function visibleTransactions<Query extends object>(query: Query): Query {
  return (query as unknown as Filterable).or("status.eq.BOOK,hold_state.eq.pending") as Query;
}
