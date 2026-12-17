import type { ComponentProps, ReactNode } from "react";
import { IconGeometry, type IconName } from "@/components/icons";

export function Card({ className = "", ...props }: ComponentProps<"div">) {
  return <div {...props} className={`rounded-card border border-card-line bg-surface ${className}`} />;
}

type CardLineProps = ComponentProps<"div"> & {
  title: string;
  subtitle?: ReactNode;
  icon?: IconName;
  tone?: "default" | "warning" | "alarm";
  detail?: boolean;
  subtitleRole?: "default" | "pin" | "one-off";
  opens?: boolean;
  trailing?: ReactNode;
};

// Card/README.md: tile lines and details lines share the same full-width hairline.
export function CardLine({ title, subtitle, icon, tone = "default", detail = false, subtitleRole = "default", opens = false, trailing, className = "", ...props }: CardLineProps) {
  const tile = tone === "alarm" ? "bg-alarm-soft text-alarm" : tone === "warning" ? "bg-warning-bg text-warning-ink" : "bg-canvas text-ink";
  const subline = tone === "alarm" ? "text-alarm" : subtitleRole === "pin" ? "font-semibold text-accent" : subtitleRole === "one-off" ? "font-semibold text-warning-ink" : "text-ink-muted";
  return (
    <div {...props} className={`standard-card-line flex items-center gap-(--space-12) px-(--space-14) ${detail ? "py-(--space-12)" : "py-[13px]"} ${className}`}>
      {icon && <span className={`flex size-[30px] shrink-0 items-center justify-center rounded-segment ${tile}`}><CardIcon name={icon} /></span>}
      <div className="flex min-w-0 flex-1 flex-col gap-(--space-2)">
        <span className={`${detail ? "t-body" : "t-strong"} font-semibold text-ink`}>{title}</span>
        {subtitle && <span className={`t-caption ${subline}`}>{subtitle}</span>}
      </div>
      {trailing}
      {opens && <CardIcon name="chevron-right" className="text-ink-faint" />}
    </div>
  );
}

function CardIcon({ name, className = "" }: { name: IconName; className?: string }) {
  return <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={name === "chevron-right" ? 2.5 : 2} strokeLinecap="round" strokeLinejoin="round" className={`shrink-0 ${className}`}><IconGeometry name={name} /></svg>;
}

// Balance rows accept already-formatted amounts; this primitive never calculates money.
export function CardBalanceLine({ label, amount, note, stale = false, stripClassName }: { label: string; amount: string; note?: string; stale?: boolean; stripClassName: string }) {
  return (
    <div className="flex items-center justify-between gap-(--space-12) t-small">
      <span className="flex min-w-0 items-center gap-(--space-8) text-ink-muted">
        <span aria-hidden="true" className={`h-[14px] w-[3px] shrink-0 rounded-xs ${stripClassName}`} />
        <span>{label}</span>
        {note && <span className="t-meta">{note}</span>}
        {stale && <span aria-hidden="true" className="size-[5px] shrink-0 rounded-full bg-stale" />}
      </span>
      <span className="shrink-0 text-right font-semibold text-ink">{amount}</span>
    </div>
  );
}
