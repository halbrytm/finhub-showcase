"use client";

import { useState, type ReactNode } from "react";
import type { LineRowView } from "@/lib/budget/grid-screen";
import type { GridLineRecord } from "@/lib/budget/plan-grid";
import { readRefundDelay, readRefundPercent } from "@/lib/budget/plan-settings";
import type { LineMode, Side } from "@shared/budget/types.ts";
import { Button } from "@/components/standard/button";
import { Card } from "@/components/standard/card";
import { Field } from "@/components/standard/field";
import { Switch } from "@/components/standard/switch";
import { Icon } from "./icons";
import { SidePanel } from "./side-panel";

// W2, the line panel (task E5; spec §4.3, §4.4, §4.7, §4.9, §4.10; frame W2 `m9TQJe` and its note
// `ZQiND`; W1c `Ji1bV` and W1d `YnrwE` for the members and the „Poza planem” group). Opened by the
// slider icon on a line row, a Drobne member and a „Poza planem” category. What it shows depends on
// what the category is now, read again on every render, so that a move turns the panel into the
// other kind as soon as the grid has it:
//   - a *Wydatki* line: STRONA KATEGORII, JAK WYPEŁNIĆ MIESIĄCE, ZWROT, DROBNE WYDATKI („Przenieś”);
//   - a *Przychody* line: STRONA and TRYB only (note);
//   - the „Drobne wydatki” line: TRYB and its member categories, each with „Wyjmij” (note, AC24);
//   - a Drobne member: STRONA, locked („Najpierw wyjmij z Drobnych wydatków”), and „Wyjmij z Drobnych
//     wydatków” (W1c note);
//   - a *poza planem* category: STRONA only, to move it back (W1d note).
// A refunded line keeps its side: the other two are off, „Najpierw wyłącz zwrot” (note; the database
// refuses both, BU056). p and n out of range say so under the field (AC20) and are not sent.
//
// The panel writes nothing itself: every change goes to the grid (`on*`), which queues it with the
// grid's own edits — sent in order, a failure kept with „Ponów”, sent once on reconnect (§4.10) — and
// asks W4 first where a re-prefill would overwrite hand-edited months.

const SECTION = "t-label font-bold uppercase text-ink-muted";
const HINT = "t-meta text-ink-muted";
const ERROR_TEXT = "text-warning-ink";

export interface LinePanelProps {
  year: number;
  /** The category the panel is about; `null` for „Drobne wydatki”. */
  categoryId: string | null;
  /** Every line row the grid draws (both sides). */
  lines: LineRowView[];
  /** The stored lines with what was just typed (`budget_lines`: mode, p and n, the months' flags). */
  records: readonly GridLineRecord[];
  sides: ReadonlyMap<string, Side>;
  members: readonly string[];
  nameOf: (categoryId: string) => string;
  /** Whether a change of this kind for this category is still on its way. */
  busy: (key: string) => boolean;
  /** A refusal the panel's last change met, in the member's words. */
  refusal: string | null;
  onClose: () => void;
  onSide: (categoryId: string, side: Side) => void;
  onMode: (line: LineRowView, record: GridLineRecord, mode: LineMode) => void;
  onRefundedOn: (line: LineRowView, record: GridLineRecord, percent: number, delay: number) => void;
  onRefundedOff: (line: LineRowView) => void;
  onRefundSettings: (line: LineRowView, percent: number, delay: number) => void;
  onDrobne: (categoryId: string, direction: "in" | "out") => void;
}

export const sideKey = (categoryId: string) => `side:${categoryId}`;
export const drobneKey = (categoryId: string) => `drobne:${categoryId}`;
export const lineKey = (lineId: string) => `line:${lineId}`;

export function LinePanel(props: LinePanelProps) {
  const { year, categoryId, lines, records, sides, members } = props;
  const line = lines.find((entry) => (categoryId === null ? entry.kind === "drobne" : entry.key === categoryId)) ?? null;
  const record = line === null ? null : records.find((entry) => entry.id === line.lineId) ?? null;
  const member = categoryId !== null && members.includes(categoryId);
  const side = categoryId === null ? "wydatki" : sides.get(categoryId) ?? null;
  const name = categoryId === null ? "Drobne wydatki" : props.nameOf(categoryId);

  let body: ReactNode;
  if (categoryId === null) {
    body = line !== null && record !== null ? <DrobneLineBody {...props} line={line} record={record} /> : null;
  } else if (member) {
    body = <MemberBody {...props} categoryId={categoryId} />;
  } else if (side === "poza_planem" || side === null || line === null || record === null) {
    // A category moved back from *poza planem* has no line until the grid's rows carry it.
    body = <SideSection {...props} categoryId={categoryId} side={side} lock={null} />;
  } else {
    body = <CategoryLineBody {...props} categoryId={categoryId} side={side} line={line} record={record} />;
  }

  const meta = categoryId !== null && (member || side === "poza_planem" || line === null)
    ? `kategoria · plan ${year}`
    : `linia · plan ${year}`;

  return (
    <SidePanel label={`Ustawienia: ${name}`} onClose={props.onClose}>
      <div className="flex flex-col gap-5">
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-0.5">
            <h2 className="truncate t-title font-bold text-ink">{name}</h2>
            <span className="t-caption font-normal text-ink-muted">{meta}</span>
          </div>
          <Button variant="text"
            type="button"
            aria-label="Zamknij"
            data-track="plan-panel-close"
            onClick={props.onClose}
            className="size-11 rounded-full! text-ink-muted!"
          >
            <Icon name="x" size={20} />
          </Button>
        </div>
        {props.refusal !== null && (
          <p role="alert" className={`t-caption font-semibold ${ERROR_TEXT}`}>{props.refusal}</p>
        )}
        {body}
      </div>
    </SidePanel>
  );
}

// ---- Sections ----

// AC65: Segmented has no disabled-option API; these per-option locks enforce the existing rules.
function Segments<T extends string>({ label, options, value, disabled, onPick }: {
  label: string;
  options: { value: T; label: string }[];
  value: T | null;
  /** The options that cannot be picked now. */
  disabled: (value: T) => boolean;
  onPick: (value: T) => void;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex w-full gap-[3px] rounded-control bg-segment-track p-[3px]">
      {options.map((option) => {
        const on = option.value === value;
        const off = !on && disabled(option.value);
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={on}
            aria-disabled={off}
            disabled={off}
            onClick={() => {
              if (!on) onPick(option.value);
            }}
            className={`flex flex-1 justify-center rounded-segment py-2 t-small whitespace-nowrap focus-ring ${
              on ? "bg-surface font-bold text-ink" : off ? "font-medium text-ink-muted opacity-(--opacity-disabled)" : "press font-medium text-ink-muted"
            }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

const SIDE_OPTIONS: { value: Side; label: string }[] = [
  { value: "wydatki", label: "Wydatki" },
  { value: "przychody", label: "Wpływy" },
  { value: "poza_planem", label: "Poza planem" },
];

/** STRONA KATEGORII (W2 `RkBz0`). `lock`: why the other sides are off, or `null`. */
function SideSection({ categoryId, side, lock, busy, onSide }: LinePanelProps & {
  categoryId: string;
  side: Side | null;
  lock: { sides: Side[]; reason: string } | null;
}) {
  const pending = busy(sideKey(categoryId));
  return (
    <section aria-label="Strona kategorii" className="flex flex-col gap-2">
      <h3 className={SECTION}>STRONA KATEGORII</h3>
      <Segments
        label="Strona kategorii"
        options={SIDE_OPTIONS}
        value={side}
        disabled={(value) => pending || (lock !== null && lock.sides.includes(value))}
        onPick={(value) => onSide(categoryId, value)}
      />
      {lock !== null && <p className={`${HINT} font-semibold`}>{lock.reason}</p>}
      <p className={HINT}>Tylko w budżecie. Poza planem = nie jest linią i nie liczy się nigdzie w budżecie.</p>
    </section>
  );
}

/** JAK WYPEŁNIĆ MIESIĄCE (W2 `W3X86`). */
function ModeSection({ year, line, record, busy, onMode }: LinePanelProps & { line: LineRowView; record: GridLineRecord }) {
  return (
    <section aria-label="Jak wypełnić miesiące" className="flex flex-col gap-2">
      <h3 className={SECTION}>JAK WYPEŁNIĆ MIESIĄCE</h3>
      <Segments<LineMode>
        label="Jak wypełnić miesiące"
        options={[
          { value: "average", label: `Średnia z ${year - 1}` },
          { value: "last_year", label: "Jak w zeszłym roku" },
        ]}
        value={record.mode}
        disabled={() => busy(lineKey(record.id))}
        onPick={(mode) => onMode(line, record, mode)}
      />
      <p className={HINT}>Zmiana trybu wypełnia 12 miesięcy od nowa. Jeśli są wpisane ręcznie, zapyta.</p>
    </section>
  );
}

/** ZWROT (W2 `e4afD`): the toggle and, while the line is refunded (or being turned so), p and n. */
function RefundSection({ line, record, busy, onRefundedOn, onRefundedOff, onRefundSettings }: LinePanelProps & {
  line: LineRowView;
  record: GridLineRecord;
}) {
  const stored = record.refund;
  // Turning the refund on needs p and n in the same write (B4b `performSetLineRefunded`): the toggle
  // shows the fields, and the line is refunded once both hold a valid value.
  const [turningOn, setTurningOn] = useState(false);
  const [percentText, setPercentText] = useState(stored === null ? "" : String(stored.percent));
  const [delayText, setDelayText] = useState(stored === null ? "" : String(stored.delay));
  const [percentError, setPercentError] = useState<string | null>(null);
  const [delayError, setDelayError] = useState<string | null>(null);
  // The stored values as last seen: a change from elsewhere (the other member, a refresh) is taken
  // into the fields unless the member is typing a different value.
  const [seen, setSeen] = useState(stored);
  if (seen !== stored && (seen?.percent !== stored?.percent || seen?.delay !== stored?.delay)) {
    setSeen(stored);
    if (stored !== null) {
      setPercentText(String(stored.percent));
      setDelayText(String(stored.delay));
      setTurningOn(false);
    }
  }
  const on = stored !== null || turningOn;
  const pending = busy(lineKey(record.id));

  /** Ends an edit of either field: both read, each error under its own field, then the write. */
  const commit = (percentNow = percentText, delayNow = delayText) => {
    const percent = readRefundPercent(percentNow);
    const delay = readRefundDelay(delayNow);
    // A field left empty while turning on is not an error yet: it has not been filled.
    const quietPercent = turningOn && percentNow.trim() === "";
    const quietDelay = turningOn && delayNow.trim() === "";
    setPercentError(percent.ok || quietPercent ? null : percent.message);
    setDelayError(delay.ok || quietDelay ? null : delay.message);
    if (!percent.ok || !delay.ok || pending) return;
    if (stored === null) {
      if (turningOn) onRefundedOn(line, record, percent.value, delay.value);
      return;
    }
    if (percent.value !== stored.percent || delay.value !== stored.delay) {
      onRefundSettings(line, percent.value, delay.value);
    }
  };

  const toggle = () => {
    if (pending) return;
    if (stored !== null) {
      onRefundedOff(line);
      setPercentError(null);
      setDelayError(null);
      return;
    }
    setTurningOn(!turningOn);
    setPercentError(null);
    setDelayError(null);
  };

  return (
    <section aria-label="Zwrot" className="flex flex-col gap-2">
      <h3 className={SECTION}>ZWROT</h3>
      <Card className="flex flex-col px-3.5 py-1">
        <div className="flex items-center gap-2.5 py-3">
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span id="refund-toggle-label" className="t-body font-semibold text-ink">Refundowana</span>
            <span className="t-meta text-ink-muted">część wraca później, np. z ubezpieczenia</span>
          </div>
          <Switch
            checked={on}
            aria-labelledby="refund-toggle-label"
            data-track="plan-refund-toggle"
            disabled={pending}
            onCheckedChange={toggle}
          />
        </div>
        {on && (
          <>
            <div aria-hidden="true" className="h-px bg-line" />
            <div className="flex gap-3 py-3">
              <NumberField
                id="refund-percent"
                label="Ile wraca"
                unit="%"
                value={percentText}
                error={percentError}
                onChange={(text) => {
                  setPercentText(text);
                  setPercentError(null);
                }}
                onCommit={(text) => commit(text, delayText)}
              />
              <NumberField
                id="refund-delay"
                label="Po ilu miesiącach"
                unit="mies. (0–6)"
                value={delayText}
                error={delayError}
                onChange={(text) => {
                  setDelayText(text);
                  setDelayError(null);
                }}
                onCommit={(text) => commit(percentText, text)}
              />
            </div>
          </>
        )}
      </Card>
      {line.refund !== null && (
        <p className={HINT}>
          Wiersz „↳ zwrot” liczy się sam: {line.refund.meta}. Miesiąc poprawiony ręcznie zostaje, reszta idzie za zmianami.
        </p>
      )}
    </section>
  );
}

function NumberField({ id, label, unit, value, error, onChange, onCommit }: {
  id: string;
  label: string;
  unit: string;
  value: string;
  error: string | null;
  onChange: (text: string) => void;
  onCommit: (text: string) => void;
}) {
  return (
    <div className="relative min-w-0 flex-1">
      <label htmlFor={id} className="t-label mb-2 block uppercase text-ink-muted">{label}</label>
      <div className="relative">
        <Field
          id={id}
          inputMode="numeric"
          autoComplete="off"
          value={value}
          error={error ?? undefined}
          onChange={(event) => onChange(event.target.value)}
          onBlur={(event) => onCommit(event.target.value)}
          onKeyDown={(event) => {
            // An Enter that confirms an IME composition (Android keyboards compose Latin text too) is not a commit.
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              onCommit(event.currentTarget.value);
            }
          }}
          className={unit === "%" ? "pr-5" : "pr-20"}
        />
        <span className="pointer-events-none absolute top-0 right-(--space-14) flex h-12 items-center t-caption whitespace-nowrap text-ink-muted">{unit}</span>
      </div>
    </div>
  );
}

/** DROBNE WYDATKI (W2 `T6DD7U`) on a *Wydatki* line: moving it in. */
function MoveInSection({ categoryId, lock, busy, onDrobne }: LinePanelProps & {
  categoryId: string;
  lock: { reason: string } | null;
}) {
  return (
    <section aria-label="Drobne wydatki" className="flex flex-col gap-2">
      <h3 className={SECTION}>DROBNE WYDATKI</h3>
      {lock !== null ? (
        <p className={`${HINT} font-semibold`}>{lock.reason}</p>
      ) : (
        <p className="t-caption text-ink-muted">
          Linia stoi osobno. Po przeniesieniu jej kwoty dodadzą się do „Drobne wydatki”, a ona zniknie z listy linii.
        </p>
      )}
      <TextButton disabled={lock !== null || busy(drobneKey(categoryId))} track="plan-drobne-in" onClick={() => onDrobne(categoryId, "in")}>
        Przenieś do Drobnych wydatków
      </TextButton>
    </section>
  );
}

function TextButton({ children, disabled, track, onClick }: { children: ReactNode; disabled: boolean; track: string; onClick: () => void }) {
  return (
    <Button variant="text"
      type="button"
      data-track={track}
      disabled={disabled}
      onClick={onClick}
      className="w-full py-2.5"
    >
      {children}
    </Button>
  );
}

// ---- Bodies ----

function CategoryLineBody(props: LinePanelProps & {
  categoryId: string;
  side: Side;
  line: LineRowView;
  record: GridLineRecord;
}) {
  const { categoryId, side, line, record } = props;
  const refunded = record.refund !== null;
  return (
    <>
      <SideSection
        {...props}
        categoryId={categoryId}
        side={side}
        lock={refunded ? { sides: ["przychody", "poza_planem"], reason: "Najpierw wyłącz zwrot" } : null}
      />
      <ModeSection {...props} line={line} record={record} />
      {side === "wydatki" && (
        <>
          <RefundSection key={record.id} {...props} line={line} record={record} />
          <MoveInSection {...props} categoryId={categoryId} lock={refunded ? { reason: "Najpierw wyłącz zwrot" } : null} />
        </>
      )}
    </>
  );
}

function MemberBody(props: LinePanelProps & { categoryId: string }) {
  const { categoryId, busy, onDrobne } = props;
  return (
    <>
      <SideSection
        {...props}
        categoryId={categoryId}
        side="wydatki"
        lock={{ sides: ["przychody", "poza_planem"], reason: "Najpierw wyjmij z Drobnych wydatków" }}
      />
      <section aria-label="Drobne wydatki" className="flex flex-col gap-2">
        <h3 className={SECTION}>DROBNE WYDATKI</h3>
        <p className="t-caption text-ink-muted">
          Kategoria jest w „Drobne wydatki”. Po wyjęciu dostanie własną linię od zera, a „Drobne wydatki” zachowają swoje kwoty.
        </p>
        <TextButton disabled={busy(drobneKey(categoryId))} track="plan-drobne-out" onClick={() => onDrobne(categoryId, "out")}>
          Wyjmij z Drobnych wydatków
        </TextButton>
      </section>
    </>
  );
}

function DrobneLineBody(props: LinePanelProps & { line: LineRowView; record: GridLineRecord }) {
  const { line, busy, onDrobne } = props;
  const members = line.members ?? [];
  return (
    <>
      <ModeSection {...props} line={line} record={props.record} />
      <section aria-label="Kategorie w Drobnych wydatkach" className="flex flex-col gap-2">
        <h3 className={SECTION}>DROBNE WYDATKI</h3>
        <Card className="flex flex-col px-3.5 py-1">
          {members.map((member, index) => (
            <div key={member.categoryId} className={`flex items-center gap-2.5 py-2.5 ${index > 0 ? "border-t border-line" : ""}`}>
              <span className="min-w-0 flex-1 truncate t-small font-semibold text-ink">{member.name}</span>
              <Button variant="text"
                type="button"
                data-track="plan-drobne-out"
                disabled={busy(drobneKey(member.categoryId))}
                onClick={() => onDrobne(member.categoryId, "out")}
                aria-label={`Wyjmij z Drobnych wydatków: ${member.name}`}
                className="py-1 pl-2"
              >
                Wyjmij
              </Button>
            </div>
          ))}
        </Card>
        <p className={HINT}>Wyjęta kategoria dostaje własną linię od zera; „Drobne wydatki” zachowują swoje kwoty.</p>
      </section>
    </>
  );
}
