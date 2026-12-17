"use client";

import { useEffect, useRef, useState } from "react";

// Six digit boxes over ONE real input. A row of six inputs would break a paste or a
// password-manager fill of all six digits at once, and would never carry
// `autocomplete="one-time-code"` as a single field; here the real input sits on top of the
// boxes, transparent, and the boxes only draw what it holds.
//
// The input is not `opacity: 0` and not `hidden`: only its text and caret are transparent, so
// password managers still see a visible one-time-code field.
type Size = "code" | "enrolment";

// The two frames differ: the code screen has 49 x 56 boxes, enrolment 50 x 50.
const BOX: Record<Size, string> = {
  code: "h-14 w-[49px]",
  enrolment: "h-[50px] w-[50px]",
};

export function CodeInput({ size, autoFocus = false }: { size: Size; autoFocus?: boolean }) {
  const [value, setValue] = useState("");
  const [focused, setFocused] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  // React resets a form after its action finishes. Follow it, so a wrong code clears the boxes
  // and the cursor is back in the first one.
  useEffect(() => {
    const input = inputRef.current;
    const form = input?.form;
    if (!input || !form) return;
    const onReset = () => {
      setValue("");
      input.focus();
    };
    form.addEventListener("reset", onReset);
    return () => form.removeEventListener("reset", onReset);
  }, []);

  const active = Math.min(value.length, 5);

  return (
    <div className="relative flex gap-2">
      {Array.from({ length: 6 }, (_, index) => (
        <div
          key={index}
          aria-hidden="true"
          className={`${BOX[size]} flex items-center justify-center rounded-control border bg-surface t-display text-ink ${
            focused && index === active ? "border-accent" : "border-line"
          }`}
        >
          {value[index]}
        </div>
      ))}
      <input
        ref={inputRef}
        name="code"
        value={value}
        // Anything that is not a digit (the space in "123 456", a dash) is dropped, and a paste
        // longer than six is cut, before it reaches the boxes.
        onChange={(event) => setValue(event.target.value.replace(/\D/g, "").slice(0, 6))}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        type="text"
        inputMode="numeric"
        pattern="[0-9]*"
        autoComplete="one-time-code"
        autoFocus={autoFocus}
        aria-label="Kod weryfikacyjny"
        // t-display (26 px), not smaller than 16: iOS zooms the page on focusing an input below 16 px.
        className="absolute inset-0 h-full w-full cursor-text bg-transparent t-display text-transparent caret-transparent outline-none selection:bg-transparent"
      />
    </div>
  );
}
