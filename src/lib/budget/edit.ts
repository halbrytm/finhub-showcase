import { moveIntoDrobne, moveOutOfDrobne } from "@shared/budget/drobne.ts";
import { prefillLine, type LineRequest, type PrefillContext } from "@shared/budget/prefill.ts";
import { checkRefund, nextYearRefundRows, refundRows } from "@shared/budget/refund.ts";
import type { LineMode, LineRefund, PlanLineMonth, Side } from "@shared/budget/types.ts";
import type { Supabase } from "@/lib/transakcje/data";
import { readMembers, readPrefillContext, type PrefillRead } from "./data";

// B4b part 2 (spec 2026-10-19-budget-2027 §4.4, §4.7, §8, §11; brief .ai/review/budget-b4b2-impl.md):
// editing a plan's lines, Drobne membership and sides. Each perform* reads what it needs under the
// caller's session, computes the new state with B4a's pure functions (never re-deriving a formula),
// and sends it with its BASIS — the stored state it computed from — to one invoker RPC
// (20261024140000_budget_edits.sql, whose header documents every payload and code). On BU051 (the
// stored rows changed meanwhile) it re-reads, recomputes and retries once, then reports "changed".
// Only error codes are ever logged: a database message can quote a value.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** B1's `budget_line_months_amount_check` / `_refund_check` bound. */
const MAX_MINOR = 999_999_999_999_999;

/** Failures every edit can end in. */
export type EditFailure =
  | "invalid" // malformed input, or a value a database check refuses
  | "forbidden" // not a member with a TOTP session
  | "not-found" // no such plan, side row, item
  | "changed" // the rows changed meanwhile, also after the one retry
  | "retry" // a deadlock or serialisation failure: try again
  | "save-failed";

export type LineOutcome =
  | { ok: true }
  | {
      ok: false;
      reason:
        | EditFailure
        | "line-gone" // the line no longer exists (e.g. moved into Drobne meanwhile)
        | "not-refunded" // a refund month or p/n on a line that is not refunded
        | "already-refunded"
        | "not-wydatki" // refunded on a line whose category is not on the Wydatki side
        | "drobne-not-refunded" // refunded on the Drobne line
        | "no-complete-months"; // nothing to prefill from (readPrefillContext)
    }
  /** A re-prefill (mode switch, refunded on) needs the member to confirm how many hand-edited
   * months it overwrites: hand-edited amounts plus hand-edited refunds. "confirm" answers the first
   * call, which writes nothing; "overwrites-changed" a second call whose count is no longer true.
   * `months` is never set by a perform* function: the budget's actions add it to an
   * "overwrites-changed" refusal (`readLineOverwrites`), so that W4 can name them (task E5). */
  | { ok: false; reason: "confirm" | "overwrites-changed"; overwrites: number; months?: number[] }
  | { ok: false; reason: "mixed-currencies"; months: number[] };

export type MoveOutcome =
  | { ok: true }
  | { ok: false; reason: EditFailure | "already-moved" | "not-wydatki" | "refunded" };

export type SideOutcome =
  | { ok: true }
  | {
      ok: false;
      reason:
        | EditFailure
        | "in-drobne" // a Drobne member stays Wydatki: move it out first
        | "refunded"; // a refunded line stays Wydatki: turn the refund off first
    };

function field(value: unknown, key: string): unknown {
  return (value as Record<string, unknown> | null)?.[key];
}

const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
const isMonth = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 12;
const isMinor = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && Math.abs(value) <= MAX_MINOR;
const isMode = (value: unknown): value is LineMode => value === "average" || value === "last_year";

function codeOf(error: unknown): string | undefined {
  return (error as { code?: string } | null)?.code;
}

function failure(code: string | undefined, where: string): EditFailure {
  if (code === "42501") return "forbidden";
  if (code === "40P01" || code === "40001") return "retry";
  if (code === "BU051") return "changed";
  // BU062 (at commit): the write would leave an active counted category with neither a line nor a
  // Drobne membership — a state the database refuses, like a check (20261024140000, section 6).
  if (code === "BU053" || code === "BU062" || code === "23514" || code === "22P02" || code === "22003") {
    return "invalid";
  }
  console.error(`budget ${where} failed`, code ?? "no code");
  return "save-failed";
}

// ---- Reading a line and its neighbours ----

interface MonthRecord {
  month: number;
  amount_minor: number;
  refund_minor: number;
  edited: boolean;
  refund_edited: boolean;
}

interface LineRecord {
  id: string;
  plan_id: string;
  kind: "category" | "drobne";
  category_id: string | null;
  mode: LineMode;
  refunded: boolean;
  refund_percent: number | null;
  refund_delay: number | null;
  budget_plans: { year: number };
  budget_line_months: MonthRecord[];
}

/** A stored line as an edit reads it. */
interface LineState {
  id: string;
  planId: string;
  year: number;
  kind: "category" | "drobne";
  categoryId: string | null;
  mode: LineMode;
  refund: LineRefund | null;
  /** 12 months, January first. */
  months: PlanLineMonth[];
}

// One line and its at most 12 months (B1: PK line_id+month, month 1–12): no read here can pass
// PostgREST's 1000 rows. The embed is ordered in the query and again when mapped (known trap 5).
const LINE_COLUMNS =
  "id, plan_id, kind, category_id, mode, refunded, refund_percent, refund_delay, budget_plans!inner(year), " +
  "budget_line_months(month, amount_minor, refund_minor, edited, refund_edited)";

function toState(row: LineRecord): LineState {
  return {
    id: row.id,
    planId: row.plan_id,
    year: row.budget_plans.year,
    kind: row.kind,
    categoryId: row.category_id,
    mode: row.mode,
    refund: row.refunded ? { percent: row.refund_percent!, delay: row.refund_delay! } : null,
    months: [...row.budget_line_months].sort((a, b) => a.month - b.month).map((m) => ({
      amountMinor: m.amount_minor, refundMinor: m.refund_minor, edited: m.edited, refundEdited: m.refund_edited,
    })),
  };
}

async function readLine(supabase: Supabase, lineId: string): Promise<LineState | null> {
  const { data, error } = await supabase.from("budget_lines").select(LINE_COLUMNS).eq("id", lineId)
    .order("month", { referencedTable: "budget_line_months" }).maybeSingle();
  if (error) throw error;
  return data ? toState(data as unknown as LineRecord) : null;
}

/** The category's own line in the plan of `year`, if that plan exists and has one (B1: at most one
 * plan per year, one line per category per plan). */
async function readYearLine(supabase: Supabase, year: number, categoryId: string): Promise<LineState | null> {
  const { data, error } = await supabase.from("budget_lines").select(LINE_COLUMNS)
    .eq("kind", "category").eq("category_id", categoryId).eq("budget_plans.year", year)
    .order("month", { referencedTable: "budget_line_months" }).maybeSingle();
  if (error) throw error;
  return data ? toState(data as unknown as LineRecord) : null;
}

async function readPlanLine(
  supabase: Supabase, planId: string, categoryId: string | null,
): Promise<LineState | null> {
  const query = supabase.from("budget_lines").select(LINE_COLUMNS).eq("plan_id", planId);
  const { data, error } = await (categoryId === null
    ? query.eq("kind", "drobne")
    : query.eq("kind", "category").eq("category_id", categoryId))
    .order("month", { referencedTable: "budget_line_months" }).maybeSingle();
  if (error) throw error;
  return data ? toState(data as unknown as LineRecord) : null;
}

async function readSide(supabase: Supabase, planId: string, categoryId: string): Promise<Side | null> {
  const { data, error } = await supabase.from("budget_category_sides").select("side")
    .eq("plan_id", planId).eq("category_id", categoryId).maybeSingle();
  if (error) throw error;
  return data ? (data as { side: Side }).side : null;
}

const amountsOf = (line: LineState | null): number[] | null =>
  line === null ? null : line.months.map((m) => m.amountMinor);

/** The basis of Y+1's line: what nextYearRefundRows reads of it (p, n, refund_edited). */
function nextBasis(next: LineState | null) {
  return next === null
    ? null
    : { lineId: next.id, refund: next.refund, refundEdited: next.months.map((m) => m.refundEdited) };
}

/** Y+1's months 1..its own delay that are not hand-edited, after Y's amounts became `yAmounts`
 * (`null`: Y no longer has the line). `null` when Y+1 has no refunded line of the category. */
function nextYearMonths(next: LineState | null, yAmounts: readonly number[] | null) {
  if (next === null || next.refund === null) return null;
  const rows = nextYearRefundRows({ refund: next.refund, months: next.months, previousAmounts: yAmounts });
  return rows.slice(0, next.refund.delay).flatMap((m, index) =>
    m.refundEdited ? [] : [{ month: index + 1, refundMinor: m.refundMinor }]);
}

/** What a re-prefill overwrites: every hand-edited amount and every hand-edited refund (a refund's
 * flag survives the refund being turned off). */
const overwritesOf = (months: readonly PlanLineMonth[]): number =>
  months.reduce((count, m) => count + (m.edited ? 1 : 0) + (m.refundEdited ? 1 : 0), 0);

/**
 * What a re-prefill of the line would overwrite now, read again (task E5; W4 reopened, note `ingvZ`:
 * „ile miesięcy wpisanych ręcznie nadpisze i które”): `overwrites` as the confirmation counts it
 * (`overwritesOf`: hand-edited amounts plus hand-edited refunds), and `months`, the months with either
 * flag, ascending — both from one read of the row. `null` for malformed input, a line that is gone, or
 * a read that failed: the caller then has only the count it already had.
 */
export async function readLineOverwrites(
  supabase: Supabase, lineId: unknown,
): Promise<{ overwrites: number; months: number[] } | null> {
  if (!isUuid(lineId)) return null;
  try {
    const line = await readLine(supabase, lineId);
    if (line === null) return null;
    return {
      overwrites: overwritesOf(line.months),
      // `toState` gives the 12 months January first (B1: PK line_id+month, 1–12).
      months: line.months.flatMap((m, index) => (m.edited || m.refundEdited ? [index + 1] : [])),
    };
  } catch (error) {
    console.error("budget read overwrites failed", codeOf(error) ?? "no code");
    return null;
  }
}

// ---- Saving a line ----

interface LineContext {
  line: LineState;
  /** Y−1's line of the same category (refundRows' reach-back), or null. */
  previous: LineState | null;
  /** Y+1's line of the same category, or null. */
  next: LineState | null;
}

interface LineWrite {
  line: { mode: LineMode; refund: LineRefund | null; months: PlanLineMonth[] };
  nextYear: { month: number; refundMinor: number }[] | null;
  confirmedOverwrites?: number;
  /** The Drobne line's re-prefill: the members it was computed from. */
  members?: string[];
}

type Step = { write: LineWrite } | { outcome: LineOutcome };

async function readContext(supabase: Supabase, lineId: string): Promise<LineContext | null> {
  const line = await readLine(supabase, lineId);
  if (line === null) return null;
  if (line.kind !== "category" || line.categoryId === null) return { line, previous: null, next: null };
  const [previous, next] = await Promise.all([
    readYearLine(supabase, line.year - 1, line.categoryId),
    readYearLine(supabase, line.year + 1, line.categoryId),
  ]);
  return { line, previous, next };
}

async function saveLine(
  supabase: Supabase,
  lineId: string,
  compute: (context: LineContext) => Step | Promise<Step>,
): Promise<LineOutcome> {
  try {
    for (let attempt = 0; ; attempt += 1) {
      const context = await readContext(supabase, lineId);
      if (context === null) return { ok: false, reason: "line-gone" };
      const step = await compute(context);
      if ("outcome" in step) return step.outcome;
      const { line, previous, next } = context;
      const { error } = await supabase.rpc("budget_save_line", {
        p_line_id: lineId,
        p_line: {
          line: step.write.line,
          nextYear: step.write.nextYear,
          confirmedOverwrites: step.write.confirmedOverwrites ?? null,
          basis: {
            line: { mode: line.mode, refund: line.refund, months: line.months },
            previous: amountsOf(previous),
            next: nextBasis(next),
            members: step.write.members ?? null,
          },
        },
      });
      if (!error) return { ok: true };
      const code = codeOf(error);
      if (code === "BU051" && attempt === 0) continue;
      if (code === "BU050") return { ok: false, reason: "line-gone" };
      if (code === "BU057") return { ok: false, reason: "not-wydatki" };
      if (code === "BU052") {
        const again = await readLine(supabase, lineId);
        if (again === null) return { ok: false, reason: "line-gone" };
        return { ok: false, reason: "overwrites-changed", overwrites: overwritesOf(again.months) };
      }
      return { ok: false, reason: failure(code, "save line") };
    }
  } catch (error) {
    return { ok: false, reason: failure(codeOf(error), "save line") };
  }
}

/** Ensures the line's own category is in the prefill's categories: readPrefillContext lists the
 * active ones and the members, and a retired category's kept line (AC27) can be re-prefilled too. */
function contextFor(loaded: Extract<PrefillRead, { ok: true }>, categoryId: string | null): PrefillContext {
  const context = loaded.context;
  if (categoryId === null || context.categories.some((c) => c.id === categoryId)) return context;
  const side = loaded.sides.get(categoryId);
  return side === undefined ? context : { ...context, categories: [...context.categories, { id: categoryId, side }] };
}

/** A re-prefill whose Y−1 is empty (#168): the new setting, the line's twelve months exactly as
 * stored — amounts, refunds and both hand-edit flags. Nothing is overwritten, so the count the RPC
 * compares (BU052) is the stored one, not the client's, and Y+1's refunds (p% of Y's unchanged
 * amounts) need no write. `members` is the Drobne basis a mode change carries. */
function keepMonths(
  line: LineState, setting: { mode: LineMode; refund: LineState["refund"] }, members: string[] | null,
) {
  return {
    line: { mode: setting.mode, refund: setting.refund, months: line.months.map((m) => ({ ...m })) },
    nextYear: null,
    confirmedOverwrites: overwritesOf(line.months),
    ...(members !== null && line.kind === "drobne" ? { members } : {}),
  };
}

/** The confirmation step shared by both re-prefills (brief decision 3: two calls). */
function confirmation(months: readonly PlanLineMonth[], confirmed: unknown): LineOutcome | null {
  const overwrites = overwritesOf(months);
  if (confirmed === undefined || confirmed === null) return { ok: false, reason: "confirm", overwrites };
  if (confirmed !== overwrites) return { ok: false, reason: "overwrites-changed", overwrites };
  return null;
}

/** A month's amount, hand-edited (§4.4, AC2, AC5). On a refunded line every refund that is not
 * hand-edited follows (refundRows, AC17–AC19, Y−1 reach-back AC18); Y+1's first n months follow too. */
export async function performSaveLineAmount(supabase: Supabase, input: unknown): Promise<LineOutcome> {
  const lineId = field(input, "lineId");
  const month = field(input, "month");
  const amountMinor = field(input, "amountMinor");
  if (!isUuid(lineId) || !isMonth(month) || !isMinor(amountMinor)) return { ok: false, reason: "invalid" };
  return saveLine(supabase, lineId, ({ line, previous, next }) => {
    let months = line.months.map((m, index) =>
      index === month - 1 ? { ...m, amountMinor, edited: true } : { ...m });
    if (line.refund !== null) {
      months = refundRows({ refund: line.refund, months, previousAmounts: amountsOf(previous) });
    }
    return {
      write: {
        line: { mode: line.mode, refund: line.refund, months },
        nextYear: nextYearMonths(next, months.map((m) => m.amountMinor)),
      },
    };
  });
}

/** A month's refund, hand-edited: it keeps its value through later changes (AC19). */
export async function performSaveLineRefund(supabase: Supabase, input: unknown): Promise<LineOutcome> {
  const lineId = field(input, "lineId");
  const month = field(input, "month");
  const refundMinor = field(input, "refundMinor");
  if (!isUuid(lineId) || !isMonth(month) || !isMinor(refundMinor)) return { ok: false, reason: "invalid" };
  return saveLine(supabase, lineId, ({ line }) => {
    if (line.refund === null) return { outcome: { ok: false, reason: "not-refunded" } };
    const months = line.months.map((m, index) =>
      index === month - 1 ? { ...m, refundMinor, refundEdited: true } : { ...m });
    // Y's amounts are unchanged, so Y+1's refunds are too.
    return { write: { line: { mode: line.mode, refund: line.refund, months }, nextYear: null } };
  });
}

interface MonthsAmount { month: number; amountMinor: number; edited: boolean }
interface MonthsRefund { month: number; refundMinor: number; refundEdited: boolean }

function monthsList<T>(value: unknown, read: (entry: unknown) => T | null): T[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 12) return null;
  const list: T[] = [];
  for (const entry of value) {
    const parsed = read(entry);
    if (parsed === null) return null;
    list.push(parsed);
  }
  return list;
}

/**
 * Several months of one line at once, each with its hand-edit flag (task E4: the planning grid's
 * fill along a row, AC57b, and its undo and redo). One `budget_save_line` call — one transaction —
 * for all of them, so a drag or its undo is never half-written. `amounts` set months' amounts and
 * `edited` (a fill marks them hand-edited; an undo restores the flag it found); `refunds` set
 * months' refunds and `refundEdited` (a refund put back to not hand-edited is recomputed by
 * refundRows from p and n, as the formula gives it). Then, as `performSaveLineAmount`, every refund
 * that is not hand-edited follows (AC17–AC19) and Y+1's first n months follow Y's new amounts.
 */
export async function performSaveLineMonths(supabase: Supabase, input: unknown): Promise<LineOutcome> {
  const lineId = field(input, "lineId");
  const amounts = monthsList<MonthsAmount>(field(input, "amounts"), (entry) => {
    const month = field(entry, "month");
    const amountMinor = field(entry, "amountMinor");
    const edited = field(entry, "edited");
    return isMonth(month) && isMinor(amountMinor) && typeof edited === "boolean" ? { month, amountMinor, edited } : null;
  });
  const refunds = monthsList<MonthsRefund>(field(input, "refunds"), (entry) => {
    const month = field(entry, "month");
    const refundMinor = field(entry, "refundMinor");
    const refundEdited = field(entry, "refundEdited");
    return isMonth(month) && isMinor(refundMinor) && typeof refundEdited === "boolean"
      ? { month, refundMinor, refundEdited } : null;
  });
  if (!isUuid(lineId) || amounts === null || refunds === null || amounts.length + refunds.length === 0) {
    return { ok: false, reason: "invalid" };
  }
  const unique = (months: readonly { month: number }[]) => new Set(months.map((m) => m.month)).size === months.length;
  if (!unique(amounts) || !unique(refunds)) return { ok: false, reason: "invalid" };
  return saveLine(supabase, lineId, ({ line, previous, next }) => {
    if (refunds.length > 0 && line.refund === null) return { outcome: { ok: false, reason: "not-refunded" } };
    let months = line.months.map((m) => ({ ...m }));
    for (const { month, amountMinor, edited } of amounts) {
      months[month - 1] = { ...(months[month - 1] as PlanLineMonth), amountMinor, edited };
    }
    for (const { month, refundMinor, refundEdited } of refunds) {
      months[month - 1] = { ...(months[month - 1] as PlanLineMonth), refundMinor, refundEdited };
    }
    if (line.refund !== null) {
      months = refundRows({ refund: line.refund, months, previousAmounts: amountsOf(previous) });
    }
    return {
      write: {
        line: { mode: line.mode, refund: line.refund, months },
        // Y's amounts are unchanged when only refunds were set, so Y+1's refunds are too.
        nextYear: amounts.length > 0 ? nextYearMonths(next, months.map((m) => m.amountMinor)) : null,
      },
    };
  });
}

/** p and n of a refunded line (AC17–AC20): the refunds that are not hand-edited follow. */
export async function performSetLineRefundSettings(supabase: Supabase, input: unknown): Promise<LineOutcome> {
  const lineId = field(input, "lineId");
  const percent = field(input, "percent");
  const delay = field(input, "delay");
  if (!isUuid(lineId) || typeof percent !== "number" || typeof delay !== "number") {
    return { ok: false, reason: "invalid" };
  }
  const refund = { percent, delay };
  try {
    checkRefund(refund);
  } catch {
    return { ok: false, reason: "invalid" };
  }
  return saveLine(supabase, lineId, ({ line, previous }) => {
    if (line.refund === null) return { outcome: { ok: false, reason: "not-refunded" } };
    const months = refundRows({ refund, months: line.months, previousAmounts: amountsOf(previous) });
    // Y's amounts are unchanged, so Y+1's refunds (p% of Y's amounts) are too.
    return { write: { line: { mode: line.mode, refund, months }, nextYear: null } };
  });
}

/** A line's mode (§4.7): all 12 months re-prefilled by prefillLine, after the member confirms the
 * hand-edited months it overwrites. Call without `confirmedOverwrites` to learn the count. */
export async function performSwitchLineMode(
  supabase: Supabase, input: unknown, now: Date = new Date(),
): Promise<LineOutcome> {
  const lineId = field(input, "lineId");
  const mode = field(input, "mode");
  const confirmed = field(input, "confirmedOverwrites");
  if (!isUuid(lineId) || !isMode(mode) || !(confirmed === undefined || confirmed === null || typeof confirmed === "number")) {
    return { ok: false, reason: "invalid" };
  }
  return saveLine(supabase, lineId, async ({ line, next }) => {
    if (line.mode === mode) return { outcome: { ok: true } };
    const refused = confirmation(line.months, confirmed);
    const loaded = await readPrefillContext(supabase, line.year, now);
    if (!loaded.ok) return { outcome: refused ?? { ok: false, reason: "no-complete-months" } };
    if (loaded.previousYearEmpty) {
      // #168: Y−1 has nothing to prefill from — store the mode, keep every month as stored.
      return { write: keepMonths(line, { mode, refund: line.refund }, loaded.drobneMembers) };
    }
    if (refused !== null) return { outcome: refused };
    const request: LineRequest = line.kind === "drobne"
      ? { kind: "drobne", members: loaded.drobneMembers, mode }
      : { kind: "category", categoryId: line.categoryId!, mode, refund: line.refund };
    const prefilled = prefillLine(contextFor(loaded, line.categoryId), request);
    if (prefilled.kind === "mixed-currencies") {
      return { outcome: { ok: false, reason: "mixed-currencies", months: prefilled.months } };
    }
    // §4.4/§4.7: Y's months are exactly the prefill's — no refundRows on Y.
    return {
      write: {
        line: { mode, refund: line.refund, months: prefilled.months },
        nextYear: nextYearMonths(next, prefilled.months.map((m) => m.amountMinor)),
        confirmedOverwrites: confirmed as number,
        ...(line.kind === "drobne" ? { members: loaded.drobneMembers } : {}),
      },
    };
  });
}

/** *Refundowana* on (with p and n) or off (§4.4). On: the line is re-prefilled in the refunded
 * branch after the confirmation (two calls, as a mode switch). Off: the refunds are zeroed, the
 * amounts and every flag stay. */
export async function performSetLineRefunded(
  supabase: Supabase, input: unknown, now: Date = new Date(),
): Promise<LineOutcome> {
  const lineId = field(input, "lineId");
  const refunded = field(input, "refunded");
  if (!isUuid(lineId) || typeof refunded !== "boolean") return { ok: false, reason: "invalid" };

  if (!refunded) {
    return saveLine(supabase, lineId, ({ line }) => {
      if (line.refund === null) return { outcome: { ok: true } };
      const months = line.months.map((m) => ({ ...m, refundMinor: 0 }));
      // Y's amounts are unchanged, so Y+1's refunds are too.
      return { write: { line: { mode: line.mode, refund: null, months }, nextYear: null } };
    });
  }

  const percent = field(input, "percent");
  const delay = field(input, "delay");
  const confirmed = field(input, "confirmedOverwrites");
  if (typeof percent !== "number" || typeof delay !== "number"
      || !(confirmed === undefined || confirmed === null || typeof confirmed === "number")) {
    return { ok: false, reason: "invalid" };
  }
  const refund = { percent, delay };
  try {
    checkRefund(refund);
  } catch {
    return { ok: false, reason: "invalid" };
  }
  return saveLine(supabase, lineId, async ({ line, next }) => {
    // Refused up front: B1's check refuses a refunded Drobne line, prefillLine throws on a
    // non-Wydatki one, and 20261024140000's trigger refuses it too (BU057).
    if (line.kind === "drobne" || line.categoryId === null) {
      return { outcome: { ok: false, reason: "drobne-not-refunded" } };
    }
    if (line.refund !== null) return { outcome: { ok: false, reason: "already-refunded" } };
    const side = await readSide(supabase, line.planId, line.categoryId);
    if (side !== "wydatki") return { outcome: { ok: false, reason: "not-wydatki" } };
    const refused = confirmation(line.months, confirmed);
    const loaded = await readPrefillContext(supabase, line.year, now);
    if (!loaded.ok) return { outcome: refused ?? { ok: false, reason: "no-complete-months" } };
    if (loaded.previousYearEmpty) {
      // #168: Y−1 has nothing to prefill from — store p and n, keep every month as stored.
      return { write: keepMonths(line, { mode: line.mode, refund }, null) };
    }
    if (refused !== null) return { outcome: refused };
    const prefilled = prefillLine(contextFor(loaded, line.categoryId), {
      kind: "category", categoryId: line.categoryId, mode: line.mode, refund,
    });
    if (prefilled.kind === "mixed-currencies") {
      return { outcome: { ok: false, reason: "mixed-currencies", months: prefilled.months } };
    }
    // AC45 via prefillLine: amounts from Y−1 DBIT, the refund row from Y−1 CRDT; no refundRows on Y.
    return {
      write: {
        line: { mode: line.mode, refund, months: prefilled.months },
        nextYear: nextYearMonths(next, prefilled.months.map((m) => m.amountMinor)),
        confirmedOverwrites: confirmed as number,
      },
    };
  });
}

// ---- Drobne moves (AC23–AC25) ----

/** Moves a category into or out of „Drobne wydatki”, only on a member's action (AC25). In: Drobne
 * grows by the category's amounts and its line goes (AC23). Out: Drobne unchanged, the category
 * gets a line of zeros (AC24). Either way Y+1's first n refund months follow (AC18: Y's line gone or
 * zero). */
export async function performMoveDrobne(supabase: Supabase, input: unknown): Promise<MoveOutcome> {
  const planId = field(input, "planId");
  const categoryId = field(input, "categoryId");
  const direction = field(input, "direction");
  if (!isUuid(planId) || !isUuid(categoryId) || (direction !== "in" && direction !== "out")) {
    return { ok: false, reason: "invalid" };
  }
  try {
    for (let attempt = 0; ; attempt += 1) {
      const plan = await supabase.from("budget_plans").select("year").eq("id", planId).maybeSingle();
      if (plan.error) throw plan.error;
      if (!plan.data) return { ok: false, reason: "not-found" };
      const year = (plan.data as { year: number }).year;
      const [side, drobne, line, next, members]: [
        Side | null, LineState | null, LineState | null, LineState | null, string[],
      ] = await Promise.all([
        readSide(supabase, planId, categoryId),
        readPlanLine(supabase, planId, null),
        readPlanLine(supabase, planId, categoryId),
        readYearLine(supabase, year + 1, categoryId),
        readMembers(supabase, planId),
      ]);
      if (side === null) return { ok: false, reason: "not-found" };
      const member = members.includes(categoryId);
      const drobneAmounts = amountsOf(drobne);
      let payload: Record<string, unknown>;
      if (direction === "in") {
        if (side !== "wydatki") return { ok: false, reason: "not-wydatki" };
        if (member || line === null) return { ok: false, reason: "already-moved" };
        if (line.refund !== null) return { ok: false, reason: "refunded" };
        const categoryAmounts = amountsOf(line)!;
        payload = {
          basis: { category: categoryAmounts, drobne: drobneAmounts, next: nextBasis(next) },
          drobne: moveIntoDrobne(drobneAmounts, categoryAmounts),
          nextYear: nextYearMonths(next, null),
        };
      } else {
        if (!member) return { ok: false, reason: "already-moved" };
        // A member with no Drobne line is a broken state; moving out still gives the zero line.
        const out = moveOutOfDrobne(drobneAmounts ?? Array.from({ length: 12 }, () => 0));
        payload = {
          basis: { category: null, drobne: drobneAmounts, next: nextBasis(next) },
          category: out.categoryAmounts,
          nextYear: nextYearMonths(next, out.categoryAmounts),
        };
      }
      const { error } = await supabase.rpc("budget_move_drobne", {
        p_plan_id: planId, p_category_id: categoryId, p_direction: direction, p_payload: payload,
      });
      if (!error) return { ok: true };
      const code = codeOf(error);
      if (code === "BU051" && attempt === 0) continue;
      if (code === "BU058") return { ok: false, reason: "already-moved" };
      if (code === "BU059") return { ok: false, reason: "not-found" };
      if (code === "BU065") return { ok: false, reason: "refunded" };
      return { ok: false, reason: failure(code, "move drobne") };
    }
  } catch (error) {
    return { ok: false, reason: failure(codeOf(error), "move drobne") };
  }
}

// ---- Sides ----

const SIDES: readonly Side[] = ["wydatki", "przychody", "poza_planem"];

/** A category's side in a plan (§4.3). The rules — a Drobne member or a refunded line stays
 * Wydatki — are the database's triggers (BU055, BU056); a zero line appears where a counted side
 * has neither a line nor a membership. Last write wins (§8). */
export async function performSetSide(supabase: Supabase, input: unknown): Promise<SideOutcome> {
  const planId = field(input, "planId");
  const categoryId = field(input, "categoryId");
  const side = field(input, "side");
  if (!isUuid(planId) || !isUuid(categoryId) || !SIDES.includes(side as Side)) {
    return { ok: false, reason: "invalid" };
  }
  try {
    const { error } = await supabase.rpc("budget_set_side", {
      p_plan_id: planId, p_category_id: categoryId, p_side: side,
    });
    if (!error) return { ok: true };
    const code = codeOf(error);
    if (code === "BU055") return { ok: false, reason: "in-drobne" };
    if (code === "BU056") return { ok: false, reason: "refunded" };
    if (code === "BU059") return { ok: false, reason: "not-found" };
    return { ok: false, reason: failure(code, "set side") };
  } catch (error) {
    return { ok: false, reason: failure(codeOf(error), "set side") };
  }
}
