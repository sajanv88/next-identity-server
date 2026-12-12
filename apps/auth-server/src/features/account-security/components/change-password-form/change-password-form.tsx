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
} from "@nuvui/react";
import { useActionState } from "react";
import { PASSWORD_MIN_LENGTH } from "@/shared/auth/constants";
import type { Dictionary } from "@/shared/i18n/dictionaries";
import { format } from "@/shared/i18n/format";
import { AuthForm, SubmitButton } from "@/shared/ui/auth-form/auth-form";
import { PasswordInput } from "@/shared/ui/localized/localized-inputs";
import { Turnstile } from "@/shared/ui/turnstile/turnstile";
import { firstInvalidField } from "@/shared/validation/field-errors";
import { changePasswordAction } from "../../actions/password";
import { CHANGE_PASSWORD_FIELDS } from "../../schemas/account";
import type { ChangePasswordState } from "../../types";
import "./change-password-form.scss";

const INITIAL: ChangePasswordState = { attempt: 0, errors: {} };

/**
 * Goes through Better Auth's handler, so the rate limiter applies (5 tries in 5 minutes). Every
 * other session is signed out; this one stays.
 */
export function ChangePasswordForm({ t }: { t: Dictionary["profile"] }) {
  const [state, action, pending] = useActionState(changePasswordAction, INITIAL);
  const { errors } = state;
  return (
    <AuthForm
      key={state.attempt}
      action={action}
      focus={firstInvalidField(errors, CHANGE_PASSWORD_FIELDS)}
    >
      {state.changed ? (
        <Alert intent="success" role="status">
          <AlertTitle>{t.changedTitle}</AlertTitle>
          <AlertDescription>{t.changedBody}</AlertDescription>
        </Alert>
      ) : null}
      {state.formError ? (
        <Alert intent="danger">
          <AlertDescription>{state.formError}</AlertDescription>
        </Alert>
      ) : null}
      <Field required>
        <FieldLabel>{t.currentPassword}</FieldLabel>
        <FieldControl>
          <PasswordInput name="currentPassword" autoComplete="current-password" />
        </FieldControl>
        <FieldError>{errors.currentPassword}</FieldError>
      </Field>
      {/* The new password and its repeat side by side, once there's room for both. */}
      <div className="change-password-form__pair">
        <Field required>
          <FieldLabel>{t.newPassword}</FieldLabel>
          <FieldControl>
            <PasswordInput name="newPassword" autoComplete="new-password" />
          </FieldControl>
          <FieldDescription>
            {format(t.passwordHint, { min: PASSWORD_MIN_LENGTH })}
          </FieldDescription>
          <FieldError>{errors.newPassword}</FieldError>
        </Field>
        <Field required>
          <FieldLabel>{t.confirmPassword}</FieldLabel>
          <FieldControl>
            <PasswordInput name="confirmPassword" autoComplete="new-password" />
          </FieldControl>
          <FieldError>{errors.confirmPassword}</FieldError>
        </Field>
      </div>
      <Turnstile />
      <div className="change-password-form__actions">
        <SubmitButton pending={pending} pendingLabel={t.changing} fill={false}>
          {t.changePassword}
        </SubmitButton>
      </div>
    </AuthForm>
  );
}
