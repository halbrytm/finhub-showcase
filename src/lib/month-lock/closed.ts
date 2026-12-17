import { warsawDate } from "@shared/calendar.ts";
import { OTHER_AUTHOR, SELF_AUTHOR } from "@/lib/comments/view";
import type { Supabase } from "@/lib/transakcje/merchant-state";
import { createClient } from "@/lib/supabase/server";

// Whether a month is closed (spec §6.2): a row of `closed_months`, keyed by the month's first day.
// Read through the signed-in user's own session, like everything in `src/`.
//
// This only reads, to draw the padlock, to say which of the two buttons a month has and who closed
// it and when. A closed month is a mark, not a lock (soft close): nothing is refused because of it.

/** The month's first day, the key of `closed_months`. */
export const firstDayOf = (month: string): string => `${month}-01`;

export async function readMonthClosed(supabase: Supabase, month: string): Promise<boolean> {
  const { data, error } = await supabase
    .from("closed_months")
    .select("month")
    .eq("month", firstDayOf(month));
  if (error) throw new Error(`closed_months: ${error.message}`);
  return data.length > 0;
}

/** Who closed a month and when, as the screens read it. */
export interface Closure {
  /** `closed_months.closed_at`, as the database returns it: the instant the change count starts from. */
  closedAt: string;
  /** `3.10`: the day of the close in Warsaw, day without a leading zero, month with one. */
  closedOn: string;
  /** The closer's display name; "Ty" or "Druga osoba" when there is none to show. */
  closedBy: string;
}

/** `3.10` for an instant, in Warsaw time. */
export function closedOnLabel(closedAt: string): string {
  const [, month, day] = warsawDate(new Date(closedAt)).split("-");
  return `${Number(day)}.${month}`;
}

/** The month's closure, or `null` when it is open. Always the current row: unlocking deletes it and
 * closing again writes a new one, so nothing older can be read. */
export async function readClosure(supabase: Supabase, month: string): Promise<Closure | null> {
  const row = await readClosureRow(supabase, month);
  return row === null ? null : nameClosure(supabase, row);
}

/** The month's `closed_months` row as stored, or `null` when it is open: what a read measured from
 * the close (`closed_at`) needs, without waiting for the closer's name (#114). */
export interface ClosureRow {
  closed_at: string;
  closed_by: string;
}

export async function readClosureRow(supabase: Supabase, month: string): Promise<ClosureRow | null> {
  const { data, error } = await supabase
    .from("closed_months")
    .select("closed_at, closed_by")
    .eq("month", firstDayOf(month));
  if (error) throw new Error(`closed_months: ${error.message}`);
  return (data as ClosureRow[])[0] ?? null;
}

/** `readClosure`'s answer for a row already read: the closer's name and the close's day. */
export async function nameClosure(supabase: Supabase, row: ClosureRow): Promise<Closure> {
  const [profile, user] = await Promise.all([
    supabase.from("member_profiles").select("display_name").eq("user_id", row.closed_by).maybeSingle(),
    supabase.auth.getUser(),
  ]);
  if (profile.error) throw new Error(`member_profiles: ${profile.error.message}`);
  const name = (profile.data as { display_name: string } | null)?.display_name.trim();
  const closedBy = name ? name : user.data.user?.id === row.closed_by ? SELF_AUTHOR : OTHER_AUTHOR;
  return { closedAt: row.closed_at, closedOn: closedOnLabel(row.closed_at), closedBy };
}

/** One closed month with who closed it and when. */
export interface MonthClosure extends Closure {
  /** `YYYY-MM`. */
  month: string;
}

/**
 * Every closed month's closure, newest month first (transaction list spec §4.9: the stream shows a
 * banner under each closed month's header). One small read of `closed_months`, the closers' names
 * read once for all of them.
 */
export async function readClosures(supabase: Supabase): Promise<MonthClosure[]> {
  const { data, error } = await supabase
    .from("closed_months")
    .select("month, closed_at, closed_by")
    .order("month", { ascending: false });
  if (error) throw new Error(`closed_months: ${error.message}`);
  const rows = data as { month: string; closed_at: string; closed_by: string }[];
  if (rows.length === 0) return [];

  const closers = [...new Set(rows.map((row) => row.closed_by))];
  const [profiles, user] = await Promise.all([
    supabase.from("member_profiles").select("user_id, display_name").in("user_id", closers),
    supabase.auth.getUser(),
  ]);
  if (profiles.error) throw new Error(`member_profiles: ${profiles.error.message}`);
  const names = new Map(
    (profiles.data as { user_id: string; display_name: string }[]).map((profile) => [
      profile.user_id,
      profile.display_name.trim(),
    ]),
  );
  return rows.map((row) => {
    const name = names.get(row.closed_by);
    const closedBy = name ? name : user.data.user?.id === row.closed_by ? SELF_AUTHOR : OTHER_AUTHOR;
    return { month: row.month.slice(0, 7), closedAt: row.closed_at, closedOn: closedOnLabel(row.closed_at), closedBy };
  });
}

/** For a page that has no client of its own yet. */
export async function closuresOf(): Promise<MonthClosure[]> {
  return readClosures(await createClient());
}

/** For a page that has no client of its own yet. */
export async function closureOf(month: string): Promise<Closure | null> {
  return readClosure(await createClient(), month);
}

/** For a page that has no client of its own yet. */
export async function isMonthClosed(month: string): Promise<boolean> {
  return readMonthClosed(await createClient(), month);
}
