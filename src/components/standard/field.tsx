"use client";

import { useId, type ComponentProps } from "react";
import { IconGeometry } from "@/components/icons";

type FieldBase = {
  label?: string;
  error?: string;
  kind?: "text" | "amount" | "search";
  alignment?: "left" | "right";
  /** A unit after the value in `ink-muted` (Field/README: „zł” at the right edge) for a field that is not the amount kind. */
  suffix?: string;
  /** The small amount field of the parts editor (CZĘŚCI frame CZ4): padding 7/10, a 16 px bold value, the caller sets the width. Not `size` — that is the input's own attribute. */
  compact?: boolean;
};

/**
 * `multiline` draws a `<textarea>` in the same frame, with the same border, focus and refused looks. With `rows`
 * it is that many lines tall; without, it is one line and grows with what is typed.
 */
export type FieldProps =
  | (FieldBase & ComponentProps<"input"> & { multiline?: false })
  | (FieldBase & ComponentProps<"textarea"> & { multiline: true });

// Field/README.md and AC41–AC44: presentation only; callers own parsing and refusal.
export function Field({
  label,
  error,
  kind = "text",
  alignment = "left",
  suffix,
  compact: compactProp = false,
  id,
  className = "",
  disabled,
  multiline = false,
  "aria-describedby": describedBy,
  ...props
}: FieldProps) {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const compact = compactProp && !multiline;
  const errorId = `${inputId}-error`;
  const described = [describedBy, error ? errorId : undefined].filter(Boolean).join(" ") || undefined;
  return (
    <div className="flex min-w-0 flex-col gap-(--space-8)">
      {label && (
        <label htmlFor={inputId} className="t-label uppercase text-ink-muted">
          {label}
        </label>
      )}
      <div
        // A search with text in it keeps the `accent` border: the list is filtered by it (/pm-cpo, wave B read).
        className={`standard-field flex rounded-control border bg-surface ${compact ? "items-center gap-(--space-4) px-(--space-10) py-[7px]" : `gap-(--space-8) px-(--space-14) ${multiline ? "min-h-12 items-start py-3" : "h-12 items-center"}`} ${kind === "search" && typeof props.value === "string" && props.value !== "" && !error ? "border-accent" : "border-line"}`}
        data-refused={error ? "true" : undefined}
        data-disabled={disabled ? "true" : undefined}
      >
        {kind === "search" && !multiline && (
          <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-ink-muted">
            <IconGeometry name="search" />
          </svg>
        )}
        {multiline ? (
          <textarea
            {...(props as ComponentProps<"textarea">)}
            rows={(props as ComponentProps<"textarea">).rows ?? 1}
            id={inputId}
            disabled={disabled}
            aria-invalid={error ? true : props["aria-invalid"]}
            aria-describedby={described}
            className={`min-w-0 flex-1 resize-none bg-transparent text-ink outline-none placeholder:text-ink-muted ${(props as ComponentProps<"textarea">).rows === undefined ? "field-sizing-content" : ""} ${kind === "amount" ? "t-title" : "t-field"} ${alignment === "right" ? "text-right" : "text-left"} ${className}`}
          />
        ) : (
          <input
            {...(props as ComponentProps<"input">)}
            id={inputId}
            disabled={disabled}
            type={(props as ComponentProps<"input">).type ?? (kind === "search" ? "search" : "text")}
            inputMode={(props as ComponentProps<"input">).inputMode ?? (kind === "amount" ? "decimal" : undefined)}
            aria-invalid={error ? true : props["aria-invalid"]}
            aria-describedby={described}
            className={`min-w-0 flex-1 bg-transparent text-ink outline-none placeholder:text-ink-muted ${compact ? "t-field font-bold" : kind === "amount" ? "t-title" : "t-field"} ${alignment === "right" ? "text-right" : "text-left"} ${className}`}
          />
        )}
        {(kind === "amount" || suffix !== undefined) && <span className={`${compact ? "t-small" : "t-body"} font-semibold text-ink-muted`}>{suffix ?? "zł"}</span>}
      </div>
      {error && <p id={errorId} role="alert" className="t-caption font-semibold text-warning-ink">{error}</p>}
    </div>
  );
}
