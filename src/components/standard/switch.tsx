"use client";

import type { ButtonHTMLAttributes } from "react";

// The standard's Switch (.ai/design/standard/project/components/Controls/README.md, AC32): one size,
// 52 x 32 with a 24 px thumb, `line` when off and `accent` when on. Its motion and disabled look live
// in `controls.css`, driven by `aria-checked` and `disabled` alone. It is controlled: the caller owns
// `checked` and hears `onCheckedChange`. The caller gives it a name (`aria-label` or `aria-labelledby`).
export function Switch({
  checked,
  onCheckedChange,
  className,
  onClick,
  ...rest
}: {
  checked: boolean;
  onCheckedChange?: (checked: boolean) => void;
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type" | "role" | "aria-checked" | "children">) {
  return (
    <button
      {...rest}
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) onCheckedChange?.(!checked);
      }}
      className={`switch focus-ring${className ? ` ${className}` : ""}`}
    >
      <span className="switch__thumb" aria-hidden="true" />
    </button>
  );
}
