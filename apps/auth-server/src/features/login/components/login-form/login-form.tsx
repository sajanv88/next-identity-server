"use client";

import {
  Alert,
  AlertActions,
  AlertDescription,
  AlertTitle,
  Button,
  Checkbox,
  Field,
  FieldControl,
  FieldError,
  FieldLabel,
  Input,
} from "@nuvui/react";
import { useActionState } from "react";
import { useI18n } from "@/shared/i18n/client";
import type { Dictionary } from "@/shared/i18n/dictionaries";
import { rich } from "@/shared/i18n/rich";
import { AuthForm, SubmitButton } from "@/shared/ui/auth-form/auth-form";
import { LeavingFor } from "@/shared/ui/leaving-for/leaving-for";
import { PasswordInput } from "@/shared/ui/localized/localized-inputs";
import { TextLink } from "@/shared/ui/text-link/text-link";
import { Turnstile } from "@/shared/ui/turnstile/turnstile";
import { firstInvalidField } from "@/shared/validation/field-errors";
import { signInAction } from "../../actions/sign-in";
import { LOGIN_FIELDS } from "../../schemas/login";
import type { LoginContext, LoginProblem, LoginState } from "../../types";
import "./login-form.scss";

type LoginStrings = Dictionary["login"];

function Problem({
  problem,
  restartUrl,
  t,
}: {
  problem: LoginProblem;
  restartUrl?: string | undefined;
  t: LoginStrings;
}) {
  const { common } = useI18n();
  switch (problem.kind) {
    case "message":
      return (
        <Alert intent="danger">
          <AlertDescription>{problem.text}</AlertDescription>
        </Alert>
      );
    case "unverified":
      return (
        <Alert intent="warning">
          <AlertTitle>{t.unverifiedTitle}</AlertTitle>
          <AlertDescription>
            {rich(t.unverifiedBody, { email: <strong>{problem.email}</strong> })}
          </AlertDescription>
        </Alert>
      );
    case "expired":
      return (
        <Alert intent="warning">
          <AlertTitle>{common.requestExpired.title}</AlertTitle>
          <AlertDescription>{common.requestExpired.body}</AlertDescription>
          {restartUrl ? (
            <AlertActions>
              <Button asChild intent="secondary" size="sm">
                {/* A route handler, not a page: a plain link. */}
                <a href={restartUrl}>{common.requestExpired.restart}</a>
              </Button>
            </AlertActions>
          ) : null}
        </Alert>
      );
  }
}

const INITIAL: LoginState = { status: "editing", attempt: 0, email: "", errors: {} };

/**
 * Inside an OIDC flow the signed query goes along, and Better Auth answers with where to go
 * next: consent (a page here) or straight back to the app (another site, so the form navigates
 * there). A second factor goes on to /two-factor. Otherwise on to returnTo.
 */
export function LoginForm({
  oidcQuery,
  returnTo,
  restartUrl,
  forgotPasswordHref,
  passkeyAutofill,
  t,
}: Pick<LoginContext, "oidcQuery" | "returnTo" | "restartUrl" | "forgotPasswordHref"> & {
  /** The browser offers saved passkeys in the email field. */
  passkeyAutofill?: boolean;
  t: LoginStrings;
}) {
  const [state, action, pending] = useActionState(signInAction, INITIAL);

  if (state.status === "leaving") return <LeavingFor url={state.url} />;

  const { errors, problem } = state;
  const focus =
    firstInvalidField(errors, LOGIN_FIELDS) ??
    (problem?.kind === "message" ? "password" : undefined);

  return (
    <AuthForm key={state.attempt} action={action} focus={focus}>
      <input type="hidden" name="oidcQuery" value={oidcQuery} />
      <input type="hidden" name="returnTo" value={returnTo} />
      {problem ? <Problem problem={problem} restartUrl={restartUrl} t={t} /> : null}
      <Field required>
        <FieldLabel>{t.email}</FieldLabel>
        <FieldControl>
          <Input
            type="email"
            name="email"
            autoComplete={passkeyAutofill ? "username webauthn" : "username"}
            inputMode="email"
            defaultValue={state.email}
          />
        </FieldControl>
        <FieldError>{errors.email}</FieldError>
      </Field>
      <Field required>
        <div className="login-form__row">
          <FieldLabel>{t.password}</FieldLabel>
          <TextLink href={forgotPasswordHref}>{t.forgotPassword}</TextLink>
        </div>
        <FieldControl>
          <PasswordInput name="password" autoComplete="current-password" />
        </FieldControl>
        <FieldError>{errors.password}</FieldError>
      </Field>
      <Field orientation="horizontal">
        <FieldControl>
          <Checkbox name="rememberMe" />
        </FieldControl>
        <FieldLabel>{t.rememberMe}</FieldLabel>
      </Field>
      <Turnstile />
      <SubmitButton pending={pending} pendingLabel={t.submitting}>
        {t.submit}
      </SubmitButton>
    </AuthForm>
  );
}
