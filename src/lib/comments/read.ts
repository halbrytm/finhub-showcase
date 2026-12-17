import { shortDateLabel, warsawDate } from "@shared/calendar.ts";
import type { createClient } from "@/lib/supabase/server";
import { OTHER_AUTHOR, SELF_AUTHOR, type CommentView } from "./view";

// Reading the comments of the rows a screen draws, through the signed-in member's own session (RLS
// decides what comes back). The comments arrive embedded in the transaction read
// (`transaction_comments(...)` in `TRANSACTION_COLUMNS`, one-to-one through the primary key), so a
// screen pays no extra round trip per page; this file turns them into what a row draws.

type Supabase = Awaited<ReturnType<typeof createClient>>;

/** One embedded comment as PostgREST returns it. */
export interface CommentRecord {
  body: string;
  updated_by: string;
  updated_at: string;
}

/** What a transaction read returns for the embed: an object for a one-to-one relationship, `null`
 * for none. An array is accepted too, because that is the shape PostgREST gives when it does not
 * see the relationship as one-to-one. */
export type EmbeddedComment = CommentRecord | CommentRecord[] | null;

function single(embedded: EmbeddedComment | undefined): CommentRecord | null {
  if (embedded === undefined || embedded === null) return null;
  return Array.isArray(embedded) ? (embedded[0] ?? null) : embedded;
}

/** Whether a row carries a comment `commentsOf` would draw (and so read the member names for). */
export function hasComment(record: { transaction_comments?: EmbeddedComment }): boolean {
  return single(record.transaction_comments) !== null;
}

const TIME = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Warsaw",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** `28 wrz, 9:42`: the day and the clock of an instant in Warsaw, hour unpadded (spec §4.1, §4.3). */
export function commentStamp(instant: string): string {
  const at = new Date(instant);
  return `${shortDateLabel(warsawDate(at))}, ${TIME.format(at).replace(/^0/, "")}`;
}

/** Who edited, as the caller sees them (spec §6.3). */
export function authorLabel(
  updatedBy: string,
  callerId: string | null,
  names: ReadonlyMap<string, string>,
): string {
  if (callerId !== null && updatedBy === callerId) return SELF_AUTHOR;
  const name = names.get(updatedBy)?.trim();
  return name ? name : OTHER_AUTHOR;
}

/** The household's display names and the caller's own id: what an author line is drawn from. */
export interface MemberNames {
  /** `member_profiles.display_name` by `user_id`, as stored (not trimmed). */
  names: ReadonlyMap<string, string>;
  /** `null` when GoTrue does not name the caller. */
  callerId: string | null;
}

/** Every member's display name and the caller's id, in one round trip. */
export async function readMemberNames(supabase: Supabase): Promise<MemberNames> {
  const [{ data: user }, profiles] = await Promise.all([
    supabase.auth.getUser(),
    supabase.from("member_profiles").select("user_id, display_name"),
  ]);
  if (profiles.error) throw new Error(`member_profiles: ${profiles.error.message}`);
  return {
    names: new Map(
      (profiles.data as { user_id: string; display_name: string }[]).map((p) => [p.user_id, p.display_name]),
    ),
    callerId: user.user?.id ?? null,
  };
}

/** The comments among `records`, by transaction id, drawn for the caller. Reads the caller's id and
 * the member names only when there is a comment to attribute. `names`, when given, is how this
 * render reads them (shared with another loader, #114); called only when there is a comment. */
export async function commentsOf(
  supabase: Supabase,
  records: readonly { id: string; transaction_comments?: EmbeddedComment }[],
  names?: () => Promise<MemberNames>,
): Promise<Record<string, CommentView>> {
  const found = records.flatMap((record) => {
    const comment = single(record.transaction_comments);
    return comment === null ? [] : [{ id: record.id, comment }];
  });
  if (found.length === 0) return {};

  const { names: memberNames, callerId } = await (names ?? (() => readMemberNames(supabase)))();

  const byId: Record<string, CommentView> = {};
  for (const { id, comment } of found) {
    byId[id] = {
      body: comment.body,
      author: authorLabel(comment.updated_by, callerId, memberNames),
      stamp: commentStamp(comment.updated_at),
      updatedAt: comment.updated_at,
    };
  }
  return byId;
}
