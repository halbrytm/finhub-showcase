"use client";

import { Button } from "@/components/standard/button";
import { Field } from "@/components/standard/field";
import { Segmented } from "@/components/standard/segmented";
import { actionContext, trackAction, useUsageError } from "@/lib/usage/actions";

import { useNavigate } from "@/components/navigation-provider";
import { useId, useState, type FormEvent } from "react";
import { warsawDate } from "@shared/calendar.ts";
import {
  MANUAL_GROUPS,
  amountLabel,
  parseItemForm,
  type ManualFieldErrors,
  type ManualGroup,
} from "@/lib/manual/form";
import { addManualItem } from "../actions";
import { CheckIcon, Failure, groupAmountText, LABEL, attempt } from "../ui";

// „Nowa pozycja ręczna" (spec §4.1, AC2, AC3, AC6; SR-8's content). Runs the same pure check the
// action runs again (`parseItemForm`), so a mistake is named before the request leaves. The amount is
// sent as typed; nothing here does arithmetic on it. On success it returns to „Aktualizacja salda",
// where the new item is listed.

const SEGMENTS: readonly { key: ManualGroup; label: string }[] = [
  { key: "konta", label: "Konta" },
  { key: "oszczednosci", label: "Oszczędności" },
  { key: "zobowiazania", label: "Zobowiązania" },
];

// Where the item will show on Home (the card's own title).
const CARD_TITLE = Object.fromEntries(MANUAL_GROUPS.map((entry) => [entry.key, entry.label])) as Record<
  ManualGroup,
  string
>;

// The owner's next item, „Gotówka w domu", goes to Oszczędności (S12).
const DEFAULT_GROUP: ManualGroup = "oszczednosci";

export function NewItemForm({ defaultDate }: { defaultDate: string }) {
  const navigate = useNavigate();
  const ids = useId();
  const [name, setName] = useState("");
  const [group, setGroup] = useState<ManualGroup>(DEFAULT_GROUP);
  const [amount, setAmount] = useState("");
  const [day, setDay] = useState(defaultDate);
  const [errors, setErrors] = useState<ManualFieldErrors>({});
  const [error, setError] = useState<string | null>(null);
  useUsageError(error);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const fields = { name, group, amount, date: day, note: "" };
    const parsed = parseItemForm(fields, warsawDate(new Date()));
    if (!parsed.ok) {
      setErrors(parsed.errors);
      setError(null);
      return;
    }
    setBusy(true);
    setErrors({});
    setError(null);
    const context = actionContext();
    const outcome = await attempt(() => addManualItem(fields));
    if (outcome.ok) {
      trackAction("balance_position_added", {}, context);
      navigate.push("/wiecej/aktualizacja-salda");
      return;
    }
    setBusy(false);
    setErrors(outcome.fields);
    setError(outcome.error);
  }

  return (
    <form noValidate onSubmit={(event) => void submit(event)} data-sections className="mt-5 flex flex-col gap-(--space-20)">
      <div>
        <Field
          id={`${ids}-name`} label="Nazwa" error={errors.name}
          type="text"
          value={name}
          onChange={(event) => setName(event.target.value)}
          autoComplete="off"
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <span className={LABEL}>Gdzie pokazać</span>
        <Segmented aria-label="Gdzie pokazać" options={SEGMENTS.map(({ key, label }) => ({ value: key, label }))} value={group} onChange={setGroup} />
        {errors.group !== undefined && (
          <p role="alert" className="t-caption font-semibold text-warning-ink">
            {errors.group}
          </p>
        )}
      </div>

      <div className="grid grid-cols-2 items-start gap-3">
        <div>
          <Field
            id={`${ids}-amount`}
            label={amountLabel(group)}
            error={errors.amount}
            kind="amount"
            type="text"
            inputMode="decimal"
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
            onBlur={() => setAmount((current) => groupAmountText(current))}
            placeholder="0,00"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
          />
        </div>
        <div>
          <Field
            id={`${ids}-date`} label="Stan na" error={errors.date}
            type="date"
            value={day}
            max={warsawDate(new Date())}
            onChange={(event) => setDay(event.target.value)}
          />
        </div>
      </div>

      <p className="t-small text-ink-muted">Pozycja pojawi się na karcie {CARD_TITLE[group]} na Home.</p>

      <Failure message={error} />
      <Button type="submit" disabled={busy} className="w-full">
        <CheckIcon />
        {busy ? "Zapisuję…" : "Dodaj pozycję"}
      </Button>
    </form>
  );
}
