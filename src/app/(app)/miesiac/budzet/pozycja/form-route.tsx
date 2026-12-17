"use client";

import { useEffect, useRef } from "react";
import { ItemForm, type ItemFormProps } from "@/components/budget-item/item-form";
import { useNavigate } from "@/components/navigation-provider";
import { takeFormOpening } from "@/lib/budget/form-opener";
import { noteNotice } from "@/lib/one-off-notice";

// The phone's full-screen host of the item form (task E2, D36: a full screen on the phone): the form
// itself is `ItemForm`; this only says where „Anuluj”, a save and a delete go.
//
// „Anuluj” goes to `cancelHref`. When that screen is the history entry right behind the form (its
// „+ Dodaj” or „Edytuj” opened it, `lib/budget/form-opener.ts`), it goes there by `history.back()`, as
// the browser's Back and the edge swipe do, so the screen comes back where it was left; otherwise by
// its link, as before.
export function ItemFormRoute({
  cancelHref,
  savedHref,
  deletedHref,
  ...form
}: Omit<ItemFormProps, "cancel" | "onSaved" | "onDeleted"> & {
  cancelHref: string;
  savedHref: string;
  deletedHref: string;
}) {
  const navigate = useNavigate();
  // Set once, at the first mount that takes the opener's note; never unset while the form is mounted.
  const openerBehind = useRef(false);
  useEffect(() => {
    if (takeFormOpening(cancelHref)) openerBehind.current = true;
  }, [cancelHref]);
  return (
    <main>
      <ItemForm
        {...form}
        cancel={{
          href: cancelHref,
          onNavigate: (event) => {
            if (!openerBehind.current) return;
            event.preventDefault();
            window.history.back();
          },
        }}
        // A pin refused after the item was saved (`saveItemAndPin`): back to the pin picker, which now
        // lists the new item, so the pin can be tried again there. The refusal is noted for the picker
        // (`one-off-notice.ts`), which says it on landing in its own words (F22).
        onSaved={(_itemId, pinError) => {
          if (pinError !== null) noteNotice(cancelHref.split("?")[0]!, pinError);
          navigate.replace(pinError === null ? savedHref : cancelHref);
        }}
        onDeleted={() => navigate.replace(deletedHref)}
      />
    </main>
  );
}
