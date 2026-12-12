"use client";

import {
  Alert,
  AlertDescription,
  Field,
  FieldControl,
  FieldDescription,
  FieldError,
  FieldLabel,
  Input,
} from "@nuvui/react";
import { useActionState } from "react";
import type { Dictionary } from "@/shared/i18n/dictionaries";
import { format } from "@/shared/i18n/format";
import { AuthForm, SubmitButton } from "@/shared/ui/auth-form/auth-form";
import { LeavingFor } from "@/shared/ui/leaving-for/leaving-for";
import { Turnstile } from "@/shared/ui/turnstile/turnstile";
import { ssoSignInAction } from "../../actions/sso-sign-in";
import type { SsoSignInContext, SsoSignInState } from "../../types";

/** The work email, then the company's own sign-in page. */
export function SsoSignInForm({
  email,
  oidcQuery,
  returnTo,
  t,
}: Pick<SsoSignInContext, "email" | "oidcQuery" | "returnTo"> & { t: Dictionary["ssoSignIn"] }) {
  const [state, action, pending] = useActionState(ssoSignInAction, {
    status: "editing",
    attempt: 0,
    email,
  } satisfies SsoSignInState);

  if (state.status === "leaving") {
    return (
      <LeavingFor url={state.url} title={format(t.takingYouTo, { provider: state.providerName })} />
    );
  }

  return (
    <AuthForm key={state.attempt} action={action} focus={state.error ? "email" : undefined}>
      <input type="hidden" name="oidcQuery" value={oidcQuery} />
      <input type="hidden" name="returnTo" value={returnTo} />
      {state.formError ? (
        <Alert intent="danger">
          <AlertDescription>{state.formError}</AlertDescription>
        </Alert>
      ) : null}
      <Field required>
        <FieldLabel>{t.workEmail}</FieldLabel>
        <FieldControl>
          <Input
            type="email"
            name="email"
            autoComplete="email"
            inputMode="email"
            defaultValue={state.email}
          />
        </FieldControl>
        <FieldDescription>{t.workEmailHint}</FieldDescription>
        <FieldError>{state.error}</FieldError>
      </Field>
      <Turnstile />
      <SubmitButton pending={pending} pendingLabel={t.submitting}>
        {t.submit}
      </SubmitButton>
    </AuthForm>
  );
}
