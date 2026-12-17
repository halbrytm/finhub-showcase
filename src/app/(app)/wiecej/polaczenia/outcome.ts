import { polishPlural } from "@shared/plural.ts";
import { formatBalance, manualDayLabel } from "@/lib/home/view";
import type { SosnaUploadOutcome } from "@/lib/sosna/upload";

// What a Sosna upload says in its section (sosna spec AC5-AC7, AC9, AC10; frames T1, T1b).
// Type-only import above: this file is safe in the browser bundle.

export interface Notice {
  tone: "ok" | "warn";
  title: string;
  body?: string;
}

export function describeOutcome(outcome: SosnaUploadOutcome): Notice {
  switch (outcome.kind) {
    case "added": {
      // Both counts inflect (`polishPlural`; owner, audit F16, /pm-cpo 2026-10-29): „1 nową / 2 nowe /
      // 5 nowych · 1 już była / 2 już były / 5 już było”.
      const added = polishPlural(outcome.rowsAdded, { one: "nową", few: "nowe", many: "nowych" });
      const present = polishPlural(outcome.rowsPresent, { one: "już była", few: "już były", many: "już było" });
      return {
        tone: "ok",
        title: outcome.accountName,
        body: `Dodano ${outcome.rowsAdded} ${added} · ${outcome.rowsPresent} ${present} · stan na ${manualDayLabel(outcome.balanceAsOf)}: ${formatBalance(outcome.balanceMinor, "PLN")}`,
      };
    }
    case "unknown-account":
      return { tone: "warn", title: `Nieznane konto •••• ${outcome.lastFour} — nic nie dodano` };
    case "not-sosna":
      return { tone: "warn", title: "To nie jest wyciąg XML z Sosna Bank", body: "Nic nie dodano." };
    case "currency":
      return { tone: "warn", title: `Waluta ${outcome.currency} — obsługujemy tylko PLN`, body: "Nic nie dodano." };
    case "empty":
      return { tone: "warn", title: "Plik nie zawiera operacji", body: "Nic nie dodano." };
    case "failed":
      return { tone: "warn", title: "Nie udało się wgrać pliku", body: "Nic nie dodano. Spróbuj jeszcze raz." };
  }
}

export const NOT_SOSNA_NOTICE: Notice = describeOutcome({ kind: "not-sosna" });
export const FAILED_NOTICE: Notice = describeOutcome({ kind: "failed" });
