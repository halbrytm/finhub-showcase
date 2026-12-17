import { IconGeometry } from "@/components/icons";
import { parseAmountMinor } from "@shared/cash/entry.ts";
import { MANUAL_SAVE_FAILED, type ManualFailure, type ManualOutcome } from "@/lib/manual/form";

export const LABEL = "t-label text-ink-muted uppercase";

/** On blur an amount that parses is shown grouped, `410 150,00` (frame E4); anything else is left as typed.
 * `parseAmountMinor` strips whitespace, so the grouped text reads back to the same grosze. */
export function groupAmountText(text: string): string {
  const parsed = parseAmountMinor(text, true);
  if (!parsed.ok) return text;
  const whole = String(Math.floor(parsed.minor / 100)).replace(/\B(?=(\d{3})+$)/g, " ");
  return `${whole},${String(parsed.minor % 100).padStart(2, "0")}`;
}

export function Failure({ message }: { message: string | null }) {
  return message === null ? null : (
    <p role="alert" className="rounded-control bg-warning-bg px-3 py-2 t-caption font-semibold text-warning-ink">
      {message}
    </p>
  );
}

export async function attempt<T extends ManualOutcome>(run: () => Promise<T>): Promise<T | ManualFailure> {
  try {
    return await run();
  } catch {
    return { ok: false, fields: {}, error: MANUAL_SAVE_FAILED };
  }
}

export function CheckIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <IconGeometry name="check" />
    </svg>
  );
}
