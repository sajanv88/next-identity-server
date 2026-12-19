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
import type { Route } from "next";
import { useActionState } from "react";
import { PASSWORD_MIN_LENGTH } from "@/shared/auth/constants";
import type { Dictionary } from "@/shared/i18n/dictionaries";
import { format } from "@/shared/i18n/format";
import { rich } from "@/shared/i18n/rich";
import { AuthForm, SubmitButton } from "@/shared/ui/auth-form/auth-form";
import { PasswordInput } from "@/shared/ui/localized/localized-inputs";
import { TextLink } from "@/shared/ui/text-link/text-link";
import { Turnstile } from "@/shared/ui/turnstile/turnstile";
import { firstInvalidField } from "@/shared/validation/field-errors";
import { signUpAction } from "../../actions/sign-up";
import { SIGN_UP_FIELDS } from "../../schemas/signup";
import type { SignUpState } from "../../types";
import "./sign-up-form.scss";

/**
 * Name, email and a new password, checked and sent by the server action. On success it says to
 * check the inbox, whatever the address: the server answers an existing address exactly like a
 * new one (and emails its owner).
 */
export function SignUpForm({
  next,
  email,
  retryHref,
  t,
}: {
  next: string;
  email: string;
  retryHref: Route;
  t: Dictionary["signUp"];
}) {
  const [state, action, pending] = useActionState(signUpAction, {
    status: "editing",
    attempt: 0,
    values: { name: "", email },
    errors: {},
  } satisfies SignUpState);

  if (state.status === "sent") {
    return (
      <div className="sign-up-form__sent">
        <Alert intent="success" role="status">
          <AlertTitle>{t.sentTitle}</AlertTitle>
          <AlertDescription>
            {rich(t.sentBody, { email: <strong>{state.email}</strong> })}
          </AlertDescription>
        </Alert>
        <p className="sign-up-form__note">
          {rich(t.wrongAddress, {
            link: <TextLink href={retryHref}>{t.useDifferentEmail}</TextLink>,
          })}
        </p>
      </div>
    );
  }

  return (
    <AuthForm
      key={state.attempt}
      action={action}
      focus={firstInvalidField(state.errors, SIGN_UP_FIELDS)}
    >
      <input type="hidden" name="next" value={next} />
      {state.formError ? (
        <Alert intent="danger">
          <AlertDescription>{state.formError}</AlertDescription>
        </Alert>
      ) : null}
      <Field required>
        <FieldLabel>{t.name}</FieldLabel>
        <FieldControl>
          <Input name="name" autoComplete="name" defaultValue={state.values.name} />
        </FieldControl>
        <FieldError>{state.errors.name}</FieldError>
      </Field>
      <Field required>
        <FieldLabel>{t.email}</FieldLabel>
        <FieldControl>
          <Input
            type="email"
            name="email"
            autoComplete="email"
            inputMode="email"
            defaultValue={state.values.email}
          />
        </FieldControl>
        <FieldError>{state.errors.email}</FieldError>
      </Field>
      <Field required>
        <FieldLabel>{t.password}</FieldLabel>
        <FieldControl>
          <PasswordInput name="password" autoComplete="new-password" />
        </FieldControl>
        <FieldDescription>{format(t.passwordHint, { min: PASSWORD_MIN_LENGTH })}</FieldDescription>
        <FieldError>{state.errors.password}</FieldError>
      </Field>
      <Turnstile />
      <SubmitButton pending={pending} pendingLabel={t.submitting}>
        {t.submit}
      </SubmitButton>
    </AuthForm>
  );
}
