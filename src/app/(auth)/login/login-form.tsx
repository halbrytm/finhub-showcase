"use client";

import { useActionState } from "react";
import { Button } from "@/components/standard/button";
import { Field } from "@/components/standard/field";
import { signIn } from "../actions";
import { ErrorBox } from "../ui";

export function LoginForm() {
  const [state, action, pending] = useActionState(signIn, {});

  return (
    // `noValidate`: a malformed e-mail must reach the server and get the Polish message of
    // AC2, not the browser's own tooltip.
    <form action={action} noValidate className="flex flex-col gap-4">
      <Field
        label="E-mail"
        type="email"
        name="email"
        autoComplete="username"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        defaultValue={state.email}
      />
      <Field label="Hasło" type="password" name="password" autoComplete="current-password" />
      {state.error ? <ErrorBox>{state.error}</ErrorBox> : null}
      <Button type="submit" variant="primary" className="w-full" disabled={pending}>
        Zaloguj
      </Button>
    </form>
  );
}
