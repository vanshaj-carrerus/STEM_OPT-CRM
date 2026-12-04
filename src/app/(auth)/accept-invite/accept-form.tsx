"use client";

import { useActionState } from "react";
import { acceptInviteAction, type AcceptState } from "./actions";
import { Field, FormAlert, Input, SubmitButton } from "@/components/ui/form";

export function AcceptInviteForm({ token, name, email, strict, alreadySet = false }: { token: string; name: string; email: string; strict: boolean; alreadySet?: boolean }) {
  const [state, action] = useActionState<AcceptState, FormData>(acceptInviteAction, {});
  return (
    <form action={action} className="space-y-4">
      <div>
        <h1 className="text-lg font-semibold">Welcome, {name.split(" ")[0]}</h1>
        <p className="text-xs text-muted-foreground">
          Set a password for <span className="font-medium text-foreground">{email}</span>.{" "}
          {strict ? "Use 12+ characters with upper/lower case, a number and a symbol." : "Use at least 8 characters."}
        </p>
      </div>
      {alreadySet && <FormAlert message="You already set a password with this link. You can set a new one here, or go straight to sign in." />}
      <FormAlert error={state.error} />
      <input type="hidden" name="token" value={token} />
      <Field label="New password" htmlFor="password">
        <Input id="password" name="password" type="password" autoComplete="new-password" required autoFocus />
      </Field>
      <Field label="Confirm password" htmlFor="confirm">
        <Input id="confirm" name="confirm" type="password" autoComplete="new-password" required />
      </Field>
      <SubmitButton className="w-full" pendingText="Saving…">
        Set password
      </SubmitButton>
    </form>
  );
}
