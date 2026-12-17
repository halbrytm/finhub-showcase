"use client";

import { useActionState } from "react";
import { Button } from "@/components/standard/button";
import { verifyCode } from "../../actions";
import { CodeInput } from "../../code-input";
import { ErrorBox } from "../../ui";

export function CodeForm() {
  const [state, action, pending] = useActionState(verifyCode, {});

  return (
    <form action={action} className="flex flex-col gap-4">
      <CodeInput size="code" autoFocus />
      {state.error ? <ErrorBox>{state.error}</ErrorBox> : null}
      <Button type="submit" variant="primary" className="w-full" disabled={pending}>
        Potwierdź
      </Button>
    </form>
  );
}
