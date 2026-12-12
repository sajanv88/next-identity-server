"use client";

import {
  Alert,
  AlertActions,
  AlertDescription,
  AlertTitle,
  Button,
  Field,
  FieldControl,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@nuvui/react";
import type { Route } from "next";
import { useActionState, useEffect } from "react";
import { AUTH_PAGES } from "@/shared/auth/auth-pages";
import { PASSWORD_MIN_LENGTH } from "@/shared/auth/constants";
import type { Dictionary } from "@/shared/i18n/dictionaries";
import { format } from "@/shared/i18n/format";
import { rich } from "@/shared/i18n/rich";
import { AuthForm, SubmitButton } from "@/shared/ui/auth-form/auth-form";
import { PasswordInput } from "@/shared/ui/localized/localized-inputs";
import { TextLink } from "@/shared/ui/text-link/text-link";
import { Turnstile } from "@/shared/ui/turnstile/turnstile";
import { firstInvalidField } from "@/shared/validation/field-errors";
import { resetPasswordAction } from "../../actions/password-reset";
import { RESET_PASSWORD_FIELDS } from "../../schemas/password-reset";
import type { ResetPasswordState } from "../../types";

const INITIAL: ResetPasswordState = { status: "editing", attempt: 0, errors: {} };

type ResetPasswordFormProps = {
  token: string;
  /** Where Continue goes once it's done. */
  next: string;
  forgotPasswordHref: Route;
  t: Dictionary["resetPassword"];
};

/**
 * The new password, typed twice. The token is single-use and lasts 15 minutes; resetting signs
 * the account out everywhere (Better Auth config).
 */
export function ResetPasswordForm({ token, next, forgotPasswordHref, t }: ResetPasswordFormProps) {
  const [state, action, pending] = useActionState(resetPasswordAction, INITIAL);

  // Keep the token out of the address bar, history and screenshots once the page has it.
  useEffect(() => {
    window.history.replaceState(
      null,
      "",
      `${AUTH_PAGES.resetPassword}?${new URLSearchParams({ next })}`,
    );
  }, [next]);

  if (state.status === "done") {
    return (
      <Alert intent="success" role="status">
        <AlertTitle>{t.doneTitle}</AlertTitle>
        <AlertDescription>{t.doneBody}</AlertDescription>
        <AlertActions>
          <Button asChild size="sm">
            {/* `next` may be a route handler (an app's authorization request): a plain link. */}
            <a href={next}>{t.continue}</a>
          </Button>
        </AlertActions>
      </Alert>
    );
  }

  if (state.status === "expired") {
    return (
      <Alert intent="warning">
        <AlertTitle>{t.expiredTitle}</AlertTitle>
        <AlertDescription>
          {rich(t.expiredBody, {
            link: <TextLink href={forgotPasswordHref}>{t.getNewLink}</TextLink>,
          })}
        </AlertDescription>
      </Alert>
    );
  }

  const { errors } = state;
  return (
    <AuthForm
      key={state.attempt}
      action={action}
      focus={firstInvalidField(errors, RESET_PASSWORD_FIELDS)}
    >
      {/* Out of the address bar, but still needed: the action sends it to Better Auth. */}
      <input type="hidden" name="token" value={token} />
      {state.formError ? (
        <Alert intent="danger">
          <AlertDescription>{state.formError}</AlertDescription>
        </Alert>
      ) : null}
      <Field required>
        <FieldLabel>{t.newPassword}</FieldLabel>
        <FieldControl>
          <PasswordInput name="password" autoComplete="new-password" />
        </FieldControl>
        <FieldDescription>{format(t.passwordHint, { min: PASSWORD_MIN_LENGTH })}</FieldDescription>
        <FieldError>{errors.password}</FieldError>
      </Field>
      <Field required>
        <FieldLabel>{t.confirmPassword}</FieldLabel>
        <FieldControl>
          <PasswordInput name="confirmPassword" autoComplete="new-password" />
        </FieldControl>
        <FieldError>{errors.confirmPassword}</FieldError>
      </Field>
      <Turnstile />
      <SubmitButton pending={pending} pendingLabel={t.submitting}>
        {t.submit}
      </SubmitButton>
    </AuthForm>
  );
}
