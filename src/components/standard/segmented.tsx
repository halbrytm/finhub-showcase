"use client";

import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import Link from "@/components/nav-link";

// The standard's Segmented control (.ai/design/standard/project/components/Controls/README.md, AC33,
// AC34): a `segment-track` track, 3 px padding, and one ground that slides to the chosen segment over
// `duration-base` with `ease-move` (styles and motion in `controls.css`). It is a radio group: the
// chosen segment is `aria-checked`, the arrow keys move the choice, and only the chosen segment is in
// the tab order. It is controlled: the caller owns `value` and hears `onChange`.
//
// `from` is for segments that are separate routes (AC34): the new page mounts this control with
// `value` set to its own segment and `from` set to the segment the user left. The ground is drawn at
// `from` for the first frame that is painted and then slides to `value`. After that it follows `value`.

//
// Segments that are routes give each option an `href` (AC34's route case): the control is then a `nav` of
// links — the router prefetches them, the chosen one is `aria-current="page"`, and each keeps its `track`
// name for usage events (`data-track`) — drawn and moving exactly as the radio group (/cto, 2026-11-09).

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  href?: string;
  track?: string;
}

export function Segmented<T extends string>({
  options,
  value,
  onChange,
  from,
  "aria-label": ariaLabel,
  className,
  compact = false,
}: {
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange?: (value: T) => void;
  from?: T;
  "aria-label": string;
  className?: string;
  /** A switch inside a card header (the savings chart's Stan | Zmiana; standard Controls/README, „Fit and the compact
   * variant”): 24 pt tall, 12 px labels, 8 px either side, each segment as wide as its own label (`controls.css`). */
  compact?: boolean;
}) {
  const valueIndex = options.findIndex((option) => option.value === value);
  const fromIndex = from === undefined ? -1 : options.findIndex((option) => option.value === from);
  const [settled, setSettled] = useState(fromIndex < 0 || fromIndex === valueIndex);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    if (settled) return;
    // Two frames: the first paints the ground at `from`, the second changes it, so there is a move to animate.
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => setSettled(true));
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [settled]);

  const groundIndex = settled ? valueIndex : fromIndex;

  // Compact segments differ in width, so the ground cannot be a share of the track: it takes the chosen segment's
  // measured offset, and is scaled from the widest segment's width to the chosen one's (and slides between them). Until measured — the server's paint — the chosen segment
  // draws its own surface (`controls.css`, `:not([data-measured])`).
  const [ground, setGround] = useState<{ x: number; w: number; base: number } | null>(null);
  // The slide is switched on a frame after the first placement, so the ground does not slide in from the left edge.
  const [slides, setSlides] = useState(false);
  useEffect(() => {
    if (ground === null || slides) return;
    const frame = requestAnimationFrame(() => setSlides(true));
    return () => cancelAnimationFrame(frame);
  }, [ground, slides]);
  useEffect(() => {
    if (!compact) return;
    const place = () => {
      const node = buttons.current[Math.max(groundIndex, 0)];
      // Drawn at the widest segment's width and scaled to the chosen one, so the slide stays a transform (AC22c).
      const base = Math.max(...buttons.current.map((button) => button?.offsetWidth ?? 0));
      if (node && base > 0) setGround({ x: node.offsetLeft, w: node.offsetWidth, base });
    };
    place();
    const observer = new ResizeObserver(place);
    for (const node of buttons.current) if (node) observer.observe(node);
    return () => observer.disconnect();
  }, [compact, groundIndex]);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (step === 0 || options.length === 0) return;
    event.preventDefault();
    const next = (Math.max(valueIndex, 0) + step + options.length) % options.length;
    const target = options[next];
    if (target !== undefined) onChange?.(target.value);
    buttons.current[next]?.focus();
  }

  const style = {
    "--segmented-count": options.length,
    "--segmented-index": Math.max(groundIndex, 0),
    ...(ground === null
      ? {}
      : { "--segmented-x": `${ground.x}px`, "--segmented-w": `${ground.base}px`, "--segmented-scale": ground.w / ground.base }),
  } as CSSProperties;
  const rootClass = `segmented${compact ? " segmented--compact" : ""}${className ? ` ${className}` : ""}`;
  const optionClass = (chosen: boolean) =>
    `segmented__option focus-ring t-small ${chosen ? "font-bold text-ink" : "font-medium text-ink-muted"}`;

  if (options.some((option) => option.href !== undefined)) {
    return (
      <nav aria-label={ariaLabel} className={rootClass} style={style}>
        <span className="segmented__ground" aria-hidden="true" />
        {options.map((option, index) => {
          const chosen = index === valueIndex;
          return (
            <Link
              key={option.value}
              href={option.href ?? ""}
              aria-current={chosen ? "page" : undefined}
              data-track={option.track}
              onClick={(event) => {
                if (chosen) {
                  event.preventDefault();
                  return;
                }
                onChange?.(option.value);
              }}
              data-label={option.label}
              className={optionClass(chosen)}
            >
              {option.label}
            </Link>
          );
        })}
      </nav>
    );
  }

  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      data-measured={ground === null ? undefined : ""}
      data-slides={slides ? "" : undefined}
      onKeyDown={onKeyDown}
      className={rootClass}
      style={style}
    >
      <span className="segmented__ground" aria-hidden="true" />
      {options.map((option, index) => {
        const chosen = index === valueIndex;
        return (
          <button
            key={option.value}
            ref={(node) => {
              buttons.current[index] = node;
            }}
            type="button"
            role="radio"
            aria-checked={chosen}
            tabIndex={chosen || (valueIndex < 0 && index === 0) ? 0 : -1}
            onClick={() => {
              if (!chosen) onChange?.(option.value);
            }}
            data-track={option.track}
            data-label={option.label}
            className={optionClass(chosen)}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
