"use client";

import type { ComponentProps } from "react";
import Link from "@/components/nav-link";
import { Button, type ButtonVariant } from "@/components/standard/button";
import { noteFormOpening } from "@/lib/budget/form-opener";

// A link that opens the item form (B4): „+ Dodaj” on the budget month, „Edytuj” on the item screen
// (B3). Its tap notes the screen it leaves (`lib/budget/form-opener.ts`), so that the form's „Anuluj”
// can go Back to it instead of mounting it anew. Otherwise it is the app's `Link`. `from`: the address
// of the screen the link is on, where its own address is not that one (`noteFormOpening`). `variant`: drawn as
// the standard Button of that variant (a link in a button's shape), still with the same tap.
export function OpensFormLink({
  href,
  from,
  variant,
  ...props
}: Omit<ComponentProps<typeof Link>, "href" | "onNavigate"> & { href: string; from?: string; variant?: ButtonVariant }) {
  const onNavigate = () => noteFormOpening(href, from);
  if (variant !== undefined) return <Button {...props} variant={variant} href={href} onNavigate={onNavigate} />;
  return <Link {...props} href={href} onNavigate={onNavigate} />;
}
