import { MAX_REFUND_DELAY, MAX_REFUND_PERCENT } from "@shared/budget/refund.ts";
import { polishPlural } from "@shared/plural.ts";
import type { GridLineMonth } from "./plan-grid";

// The words of the planning screen's settings and approval (task E5; spec §4.4, §4.7, §4.10, AC7,
// AC20; frames W2 `m9TQJe`, W3 `mMSFA`, W3b `l2O6A3`, W4 `xlHtZ` and the notes beside them). Pure: no
// I/O, no React. Where a frame gives the copy it is the frame's, word for word; where a frame shows one
// state of several, the others follow its pattern (each such string says so).

/** Months as W4 names them („marzec, kwiecień, listopad”). */
export const MONTH_NAMES = [
  "styczeń", "luty", "marzec", "kwiecień", "maj", "czerwiec",
  "lipiec", "sierpień", "wrzesień", "październik", "listopad", "grudzień",
];

const PROPOSAL_ACCUSATIVE = { one: "propozycję", few: "propozycje", many: "propozycji" };
const HAND_MONTHS = {
  one: "miesiąc wpisany ręcznie",
  few: "miesiące wpisane ręcznie",
  many: "miesięcy wpisanych ręcznie",
};

// ---- W4: what a re-prefill overwrites ----

/**
 * What a re-prefill (a mode switch, refunded on) overwrites on a line, as B4b counts it
 * (`overwritesOf`, `src/lib/budget/edit.ts`): every hand-edited amount plus every hand-edited refund —
 * the number the write must be sent with (`confirmedOverwrites`). `months` are the months with either
 * flag, ascending: what W4 names („Nadpisze 3 miesiące wpisane ręcznie: …”). Zero `count`: no W4
 * (note `ingvZ`: „Gdy żaden miesiąc nie jest wpisany ręcznie, okno się nie pokazuje”).
 */
export function overwritesOf(months: readonly GridLineMonth[]): { count: number; months: number[] } {
  let count = 0;
  const named: number[] = [];
  months.forEach((month, index) => {
    count += (month.edited ? 1 : 0) + (month.refundEdited ? 1 : 0);
    if (month.edited || month.refundEdited) named.push(index + 1);
  });
  return { count, months: named };
}

/** W4 `OdqO0`: „Nadpisze 3 miesiące wpisane ręcznie: marzec, kwiecień, listopad.” */
export function overwriteWarning(months: readonly number[]): string {
  const names = months.map((month) => MONTH_NAMES[month - 1]).join(", ");
  return `Nadpisze ${months.length} ${polishPlural(months.length, HAND_MONTHS)}: ${names}.`;
}

export type RefillReason = { kind: "mode"; mode: "average" | "last_year" } | { kind: "refunded" };

/** W4's title, body and button. The frame shows a switch to *jak w zeszłym roku*; a switch to
 * *średnia* and turning the refund on follow its pattern (note `ingvZ` names both occasions). */
export function refillCopy(reason: RefillReason, lineName: string, previousYear: number, months: number): {
  title: string;
  body: string;
  confirm: string;
} {
  if (reason.kind === "refunded") {
    return {
      title: `Włączyć zwrot w „${lineName}”?`,
      // AC45: the amounts from the year before's DBIT only, the refund row from its CRDT only.
      body: `Wszystkie 12 miesięcy wypełnią się od nowa z ${previousYear}: kwota z wydatków, zwrot z tego, co wtedy wróciło.`,
      confirm: `Włącz i nadpisz ${months}`,
    };
  }
  if (reason.mode === "last_year") {
    return {
      title: `Wypełnić „${lineName}” jak w zeszłym roku?`,
      body: `Wszystkie 12 miesięcy dostanie kwoty z tych samych miesięcy ${previousYear}.`,
      confirm: `Wypełnij i nadpisz ${months}`,
    };
  }
  return {
    title: `Wypełnić „${lineName}” średnią z ${previousYear}?`,
    body: `Wszystkie 12 miesięcy dostanie średnią miesięczną z ${previousYear}.`,
    confirm: `Wypełnij i nadpisz ${months}`,
  };
}

// ---- W2: p and n (AC20) ----

export type FieldRead = { ok: true; value: number } | { ok: false; message: string };

function wholeIn(text: string, max: number): FieldRead {
  const message = `Wpisz liczbę od 0 do ${max}`;
  const compact = text.trim();
  if (!/^\d{1,3}$/.test(compact)) return { ok: false, message };
  const value = Number(compact);
  return value <= max ? { ok: true, value } : { ok: false, message };
}

/** „Ile wraca”: a whole percentage 0–100 (AC20, B1's `budget_lines_refund_percent_check`). */
export function readRefundPercent(text: string): FieldRead {
  return wholeIn(text, MAX_REFUND_PERCENT);
}

/** „Po ilu miesiącach”: a whole number of months 0–6 (AC20, `budget_lines_refund_delay_check`). */
export function readRefundDelay(text: string): FieldRead {
  return wholeIn(text, MAX_REFUND_DELAY);
}

// ---- W3, W3b: approval (AC7) ----

/** W3 `n00A26`: „Niezachowane propozycje zostaną usunięte (2): Wakacje Chorwacja, Obóz Zosi.”
 * `null` without suggestions (note `ZBczP`: „Bez propozycji: okno bez listy”). */
export function discardedLine(names: readonly string[]): string | null {
  if (names.length === 0) return null;
  return `Niezachowane propozycje zostaną usunięte (${names.length}): ${names.join(", ")}.`;
}

/** W3 `a7lc8` / W3b `HWF4B`: „Zatwierdź i usuń 2 propozycje”; without suggestions „Zatwierdź plan”
 * (the top bar's „Zatwierdź plan…” without its ellipsis: the frames draw no button for that state). */
export function approveLabel(count: number): string {
  return count === 0 ? "Zatwierdź plan" : `Zatwierdź i usuń ${count} ${polishPlural(count, PROPOSAL_ACCUSATIVE)}`;
}

const NOW_DISCARDED = { one: "usunięta zostanie", few: "usunięte zostaną", many: "usuniętych zostanie" };
const KEPT = { one: "została zachowana", few: "zostały zachowane", many: "zostało zachowanych" };
const DELETED = { one: "została odrzucona", few: "zostały odrzucone", many: "zostało odrzuconych" };

/**
 * W3b `AnoZs`: „W międzyczasie ktoś zmienił propozycje. Teraz usunięta zostanie 1: Obóz Zosi (Wakacje
 * Chorwacja została zachowana).” The frame shows one discarded and one kept; other numbers, none left,
 * and a suggestion rejected meanwhile follow its pattern.
 */
export function changedLine(now: readonly string[], kept: readonly string[], deleted: readonly string[]): string {
  const head = now.length === 0
    ? "W międzyczasie ktoś zmienił propozycje. Teraz żadna nie zostanie usunięta"
    : `W międzyczasie ktoś zmienił propozycje. Teraz ${polishPlural(now.length, NOW_DISCARDED)} ${now.length}: ${now.join(", ")}`;
  const notes = [
    kept.length === 0 ? null : `${kept.join(", ")} ${polishPlural(kept.length, KEPT)}`,
    deleted.length === 0 ? null : `${deleted.join(", ")} ${polishPlural(deleted.length, DELETED)}`,
  ].filter((note): note is string => note !== null);
  return notes.length === 0 ? `${head}.` : `${head} (${notes.join("; ")}).`;
}
