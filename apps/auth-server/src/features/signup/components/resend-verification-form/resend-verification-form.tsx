"use client";

import {
  Alert,
  AlertDescription,
  AlertTitle,
  Field,
  FieldControl,
  FieldError,
  FieldLabel,
  Input,
} from "@nuvui/react";
import { useActionState } from "react";
import type { Dictionary } from "@/shared/i18n/dictionaries";
import { rich } from "@/shared/i18n/rich";
import { AuthForm, SubmitButton } from "@/shared/ui/auth-form/auth-form";
import { Turnstile } from "@/shared/ui/turnstile/turnstile";
import { resendVerificationAction } from "../../actions/sign-up";
import type { ResendVerificationState } from "../../types";

const INITIAL: ResendVerificationState = { status: "editing", attempt: 0, email: "" };

/**
 * Asks for a new confirmation link. The answer is the same whether or not the address is
 * waiting to be confirmed, so it can't be used to find accounts.
 */
export function ResendVerificationForm({
  next,
  t,
}: {
  next: string;
  t: Dictionary["verifyEmail"];
}) {
  const [state, action, pending] = useActionState(resendVerificationAction, INITIAL);

  if (state.status === "sent") {
    return (
      <Alert intent="success" role="status">
        <AlertTitle>{t.sentTitle}</AlertTitle>
        <AlertDescription>
          {rich(t.sentBody, { email: <strong>{state.email}</strong> })}
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <AuthForm key={state.attempt} action={action} focus={state.error ? "email" : undefined}>
      <input type="hidden" name="next" value={next} />
      {state.formError ? (
        <Alert intent="danger">
          <AlertDescription>{state.formError}</AlertDescription>
        </Alert>
      ) : null}
      <Field required>
        <FieldLabel>{t.email}</FieldLabel>
        <FieldControl>
          <Input
            type="email"
            name="email"
            autoComplete="email"
            inputMode="email"
            defaultValue={state.email}
          />
        </FieldControl>
        <FieldError>{state.error}</FieldError>
      </Field>
      <Turnstile />
      <SubmitButton pending={pending} pendingLabel={t.submitting}>
        {t.submit}
      </SubmitButton>
    </AuthForm>
  );
}
