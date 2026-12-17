import type { ComponentProps } from "react";
import NavLink from "@/components/nav-link";

export type ButtonVariant =
  | "primary"
  | "ink"
  | "secondary"
  | "outline"
  | "text"
  | "destructive"
  | "destructive-text";

const looks: Record<ButtonVariant, string> = {
  primary: "bg-accent text-surface press-accent",
  ink: "bg-ink text-surface press-ink",
  secondary: "border border-card-line bg-surface text-ink press",
  outline: "border-[1.5px] border-accent bg-surface text-accent press",
  text: "text-accent press-text",
  destructive: "bg-warning-ink text-surface press-warning",
  "destructive-text": "text-warning-ink press-text",
};

type Look = {
  variant?: ButtonVariant;
  size?: "default" | "small";
};

// A button, or with `href` a link in the same shape. An internal path (`/…`) is the app's `NavLink`, so a tap
// that waits on the server shows the glint and `prefetch`, `onNavigate` and `usage` mean what they do there;
// any other address (`otpauth:`, `https:`) is a plain `<a>`, which has none of those.
type AsButton = Look & ComponentProps<"button"> & { href?: undefined };
type AsLink = Look & Omit<ComponentProps<typeof NavLink>, "href"> & { href: string };

// Sizes and variants: standard/components/Button/README.md; spec AC39–AC40.
export function Button(props: AsButton | AsLink) {
  const { variant = "primary", size = "default", className = "", ...rest } = props;
  const text = variant === "text" || variant === "destructive-text";
  const shape = text
    ? "t-body rounded-segment font-bold"
    : size === "small"
      ? "h-9 rounded-control px-(--space-14) t-small font-semibold"
      : "h-12 rounded-card px-(--space-14) t-strong";
  const classes = `standard-button focus-ring relative inline-flex shrink-0 items-center justify-center gap-(--space-6) ${shape} ${looks[variant]} ${className}`;

  if (rest.href !== undefined) {
    const { href, ...link } = rest;
    if (href.startsWith("/") && !href.startsWith("//")) {
      return <NavLink {...link} href={href} className={classes} />;
    }
    // Not the app's own address: the router has nothing to say about it, so Link-only props are dropped.
    const anchor = omit(link, LINK_ONLY);
    return <a {...anchor} href={href} className={classes} />;
  }

  const { type = "button", ...button } = rest;
  return <button {...button} type={type} className={classes} />;
}

// What `next/link` takes that an `<a>` does not.
const LINK_ONLY = ["as", "legacyBehavior", "locale", "onNavigate", "passHref", "prefetch", "replace", "scroll", "shallow", "transitionTypes", "usage"] as const;

function omit<T extends object>(source: T, keys: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(source).filter(([key]) => !keys.includes(key)));
}
