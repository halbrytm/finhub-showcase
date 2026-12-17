"use client";

import { useRouter } from "next/navigation";
import { startTransition, useState, type ReactNode } from "react";
import { createPlan } from "@/app/(app)/budzet/actions";
import { ConfirmSheet } from "@/components/month-lock/confirm-sheet";
import { useNavigate } from "@/components/navigation-provider";
import { Button } from "@/components/standard/button";
import type { CreatePlanOutcome } from "@/lib/budget/create";
import { planGridHref } from "@/lib/budget/entry";
import { SAVE_FAILED } from "@/lib/transakcje/outcome";
import { actionContext, trackAction, useUsageError } from "@/lib/usage/actions";
import { Icon } from "./icons";

// „Utwórz plan {Y}” in its three places (spec §4.10; frames B2 `rdeeM`, B1e `Qfn5I`, B9 `A5cs8k`):
// the empty month's button creates at once (B2: one button, no wizard steps); the November card and
// Więcej's row ask once first (B9 note: „Utworzyć wersję roboczą planu 2027? Wypełni się z 2026.”).
// Creating is B4b's built action (`createPlan`), which prefills from the year before (§4.7). From the
// empty month (B2) its `revalidatePath` redraws the screen, so the member stays where they are, on a
// draft (§4.10 „B2”); from Więcej (B9) and the November card (B1e) the app then opens the new plan's
// grid (§4.10 „Creating next year's plan”: „asks once and opens the planning grid”; task E4-b).

type From = "more" | "november_card" | "empty_month";

/** What a refusal tells the member. The reasons are `CreatePlanOutcome`'s. */
function messageOf(outcome: Exclude<CreatePlanOutcome, { ok: true }>, year: number): string {
  switch (outcome.reason) {
    case "plan-exists":
      return `Plan na ${year} już istnieje.`;
    case "no-complete-months":
      return `Plan wypełnia się z pełnych miesięcy ${year - 1}, a żaden się jeszcze nie skończył.`;
    case "mixed-currencies":
      return `Nie da się wypełnić planu: w ${year - 1} są transakcje w różnych walutach.`;
    case "retry":
      return "Nie udało się — spróbuj jeszcze raz.";
    default:
      return SAVE_FAILED;
  }
}

function useCreatePlan({ year, prefill, from, onCreated }: {
  year: number;
  prefill: "from_plan" | "from_actuals";
  from: From;
  onCreated?: () => void;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useUsageError(error);

  async function create(): Promise<boolean> {
    const context = actionContext();
    setBusy(true);
    setError(null);
    let outcome: CreatePlanOutcome;
    try {
      outcome = await createPlan({ year });
    } catch {
      outcome = { ok: false, reason: "save-failed" };
    }
    setBusy(false);
    if (!outcome.ok) {
      setError(messageOf(outcome, year));
      // The plan was made meanwhile (another member, another device): redraw the screen so that the
      // existing plan shows in place of the prompt, the message kept for as long as it is mounted.
      if (outcome.reason === "plan-exists") startTransition(() => router.refresh());
      return false;
    }
    const device = window.matchMedia("(min-width: 768px)").matches ? "wide" : "phone";
    trackAction("budget_plan_created", { prefill, device, from }, context);
    onCreated?.();
    return true;
  }

  return { busy, error, setError, create };
}

/** B2's button: creates the plan of the month's year at once. */
export function CreatePlanButton({ year, prefill }: { year: number; prefill: "from_plan" | "from_actuals" }) {
  const { busy, error, create } = useCreatePlan({ year, prefill, from: "empty_month" });
  return (
    <>
      <Button disabled={busy} data-track="budget-create-plan" onClick={() => void create()} className="w-full">
        {busy ? "Tworzę…" : `Utwórz plan ${year}`}
      </Button>
      {error !== null && (
        <p role="alert" className="text-center t-caption font-semibold text-warning-ink">{error}</p>
      )}
    </>
  );
}

/** Asks once (B9), then creates. Shared by the November card and Więcej's row. */
function ConfirmCreate({ year, prefill, from, onCreated, children, className, track }: {
  year: number;
  prefill: "from_plan" | "from_actuals";
  from: From;
  onCreated?: () => void;
  children: ReactNode;
  className: string;
  track: string;
}) {
  const [asking, setAsking] = useState(false);
  const { busy, error, setError, create } = useCreatePlan({ year, prefill, from, onCreated });
  return (
    <>
      <button type="button" aria-haspopup="dialog" data-track={track} onClick={() => setAsking(true)} className={className}>
        {children}
      </button>
      {asking && (
        <ConfirmSheet
          title={`Utworzyć wersję roboczą planu ${year}?`}
          confirmLabel="Utwórz"
          busyLabel="Tworzę…"
          busy={busy}
          error={error}
          onConfirm={() => void create().then((ok) => ok && setAsking(false))}
          onClose={() => {
            setAsking(false);
            setError(null);
          }}
        >
          <p className="t-small text-ink-muted">Wypełni się z {year - 1}.</p>
        </ConfirmSheet>
      )}
    </>
  );
}

/** B1e: from 1 November, on the current month, while next year has no plan. Once created, the new
 * plan's grid opens (task E4-b). */
export function NextYearCard({ year, prefill }: { year: number; prefill: "from_plan" | "from_actuals" }) {
  const navigate = useNavigate();
  return (
    <ConfirmCreate
      year={year}
      prefill={prefill}
      from="november_card"
      track="budget-create-plan"
      onCreated={() => navigate.push(planGridHref(year))}
      className="press flex w-full items-center gap-3 rounded-card border border-card-line bg-surface px-3.5 py-3 text-left"
    >
      <Icon name="calendar" size={16} className="text-accent" />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="t-strong text-ink">Utwórz plan {year}</span>
        <span className="t-small text-ink-muted">wersja robocza, wypełniona z {year - 1}</span>
      </span>
      <Icon name="chevron-right" size={16} className="text-ink-muted" />
    </ConfirmCreate>
  );
}

/** B9: Więcej → BUDŻET. After creating, the new plan's grid (W1) opens (task E4-b). */
export function MoreCreatePlanRow({ year, prefill, className, children }: {
  year: number;
  prefill: "from_plan" | "from_actuals";
  className: string;
  children: ReactNode;
}) {
  const navigate = useNavigate();
  return (
    <ConfirmCreate
      year={year}
      prefill={prefill}
      from="more"
      track="more-budget"
      className={`${className} w-full`}
      onCreated={() => navigate.push(planGridHref(year))}
    >
      {children}
    </ConfirmCreate>
  );
}
