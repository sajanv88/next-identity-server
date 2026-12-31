"use client";

import {
  Alert,
  AlertDescription,
  AlertTitle,
  Checkbox,
  Field,
  FieldControl,
  FieldDescription,
  FieldError,
  FieldLabel,
  Input,
} from "@nuvui/react";
import type { Route } from "next";
import { useActionState } from "react";
import type { Dictionary } from "@/shared/i18n/dictionaries";
import { rich } from "@/shared/i18n/rich";
import { AuthForm, SubmitButton } from "@/shared/ui/auth-form/auth-form";
import { LeavingFor } from "@/shared/ui/leaving-for/leaving-for";
import { OtpField } from "@/shared/ui/localized/localized-inputs";
import { TextLink } from "@/shared/ui/text-link/text-link";
import { Turnstile } from "@/shared/ui/turnstile/turnstile";
import { verifyAction } from "../../actions/verify";
import type { SecondFactorMethod, VerifyProblem, VerifyState } from "../../types";

type TwoFactorStrings = Dictionary["twoFactor"];

function Problem({
  problem,
  loginHref,
  t,
}: {
  problem: VerifyProblem;
  loginHref: Route;
  t: TwoFactorStrings;
}) {
  if (problem.kind === "expired") {
    return (
      <Alert intent="warning">
        <AlertTitle>{t.expiredTitle}</AlertTitle>
        <AlertDescription>
          {rich(t.expiredBody, { link: <TextLink href={loginHref}>{t.signInAgain}</TextLink> })}
        </AlertDescription>
      </Alert>
    );
  }
  return (
    <Alert intent="danger">
      <AlertDescription>{problem.text}</AlertDescription>
    </Alert>
  );
}

const INITIAL: VerifyState = { status: "editing", attempt: 0 };

type VerifyFormProps = {
  method: SecondFactorMethod;
  oidcQuery: string;
  returnTo: string;
  loginHref: Route;
  t: TwoFactorStrings;
};

/**
 * The second step of signing in, checked by the server action. Inside an OIDC flow the signed
 * query goes along and Better Auth continues to consent (a page here) or the app (another site,
 * so the form navigates there). Otherwise on to returnTo.
 */
export function VerifyForm({ method, oidcQuery, returnTo, loginHref, t }: VerifyFormProps) {
  const [state, action, pending] = useActionState(verifyAction, INITIAL);

  if (state.status === "leaving") return <LeavingFor url={state.url} />;
  const { error, problem } = state;

  return (
    <AuthForm key={state.attempt} action={action} focus={error ? "code" : undefined}>
      <input type="hidden" name="method" value={method} />
      <input type="hidden" name="oidcQuery" value={oidcQuery} />
      <input type="hidden" name="returnTo" value={returnTo} />
      {problem ? <Problem problem={problem} loginHref={loginHref} t={t} /> : null}
      {method === "totp" ? (
        <Field required className="code-field">
          {/* A row of boxes isn't something a <label> can point at. */}
          <FieldLabel asChild>
            <span>{t.appCode}</span>
          </FieldLabel>
          <FieldControl>
            <OtpField name="code" groupSize={3} autoComplete="one-time-code" />
          </FieldControl>
          <FieldDescription>{t.appCodeHint}</FieldDescription>
          <FieldError>{error}</FieldError>
        </Field>
      ) : (
        <Field required>
          <FieldLabel>{t.backupCode}</FieldLabel>
          <FieldControl>
            <Input
              name="code"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              placeholder="xxxxx-xxxxx"
            />
          </FieldControl>
          <FieldDescription>{t.backupCodeHint}</FieldDescription>
          <FieldError>{error}</FieldError>
        </Field>
      )}
      <Field orientation="horizontal">
        <FieldControl>
          <Checkbox name="trustDevice" />
        </FieldControl>
        <FieldLabel>{t.trustDevice}</FieldLabel>
      </Field>
      <Turnstile />
      <SubmitButton pending={pending} pendingLabel={t.submitting}>
        {t.submit}
      </SubmitButton>
    </AuthForm>
  );
}
