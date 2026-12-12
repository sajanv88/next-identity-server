"use client";

import {
  Alert,
  AlertDescription,
  AlertTitle,
  Field,
  FieldControl,
  FieldDescription,
  FieldError,
  FieldLabel,
  Input,
} from "@nuvui/react";
import { useActionState } from "react";
import type { Dictionary } from "@/shared/i18n/dictionaries";
import { rich } from "@/shared/i18n/rich";
import { AuthForm, SubmitButton } from "@/shared/ui/auth-form/auth-form";
import { TextLink } from "@/shared/ui/text-link/text-link";
import { Turnstile } from "@/shared/ui/turnstile/turnstile";
import { requestMagicLinkAction } from "../../actions/magic-link";
import type { MagicLinkContext, MagicLinkState } from "../../types";
import "./magic-link-form.scss";

const INITIAL: MagicLinkState = { status: "editing", attempt: 0, email: "" };

/**
 * Asks for a sign-in link, through the server action. Whatever the address, the answer is the
 * same: the server sends nothing to unknown addresses or accounts with two-factor on.
 */
export function MagicLinkForm({
  callbackURL,
  errorCallbackURL,
  retryHref,
  t,
}: Pick<MagicLinkContext, "callbackURL" | "errorCallbackURL" | "retryHref"> & {
  t: Dictionary["magicLink"];
}) {
  const [state, action, pending] = useActionState(requestMagicLinkAction, INITIAL);

  if (state.status === "sent") {
    return (
      <div className="magic-link-form__sent">
        <Alert intent="success" role="status">
          <AlertTitle>{t.sentTitle}</AlertTitle>
          <AlertDescription>
            {rich(t.sentBody, { email: <strong>{state.email}</strong> })}
          </AlertDescription>
        </Alert>
        <p className="magic-link-form__note">
          {rich(t.nothingArrived, { link: <TextLink href={retryHref}>{t.tryAgain}</TextLink> })}
        </p>
      </div>
    );
  }

  return (
    <AuthForm key={state.attempt} action={action} focus={state.error ? "email" : undefined}>
      <input type="hidden" name="callbackURL" value={callbackURL} />
      <input type="hidden" name="errorCallbackURL" value={errorCallbackURL} />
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
        <FieldDescription>{t.emailHint}</FieldDescription>
        <FieldError>{state.error}</FieldError>
      </Field>
      <Turnstile />
      <SubmitButton pending={pending} pendingLabel={t.submitting}>
        {t.submit}
      </SubmitButton>
    </AuthForm>
  );
}
