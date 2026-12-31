"use client";

import {
  Alert,
  AlertDescription,
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
  AlertDialogTrigger,
  Button,
  Field,
  FieldControl,
  FieldDescription,
  FieldError,
  FieldLabel,
  Input,
} from "@nuvui/react";
import Form from "next/form";
import { useActionState, useState } from "react";
import type { Dictionary } from "@/shared/i18n/dictionaries";
import { PasswordInput } from "@/shared/ui/localized/localized-inputs";
import { Turnstile } from "@/shared/ui/turnstile/turnstile";
import { deleteAccountAction } from "../../actions/delete-account";
import type { DeleteAccountState } from "../../types";
import "./delete-account.scss";

const FORM_ID = "delete-account-form";

const INITIAL: DeleteAccountState = { attempt: 0, errors: {} };

/** The form, inside the dialog's content: each opening starts empty. */
function DeleteAccountForm({ email, t }: { email: string; t: Dictionary["profile"] }) {
  const [state, formAction, pending] = useActionState(deleteAccountAction, INITIAL);
  const [typed, setTyped] = useState("");
  const { errors } = state;
  return (
    <>
      <Form
        key={state.attempt}
        id={FORM_ID}
        action={formAction}
        className="delete-account__form"
        noValidate
      >
        {state.formError ? (
          <Alert intent="danger">
            <AlertDescription>{state.formError}</AlertDescription>
          </Alert>
        ) : null}
        <Field required>
          <FieldLabel>{t.deleteConfirmLabel}</FieldLabel>
          <FieldDescription>
            <span className="delete-account__email">{email}</span>
          </FieldDescription>
          <FieldControl>
            <Input
              name="confirmation"
              defaultValue={typed}
              onChange={(event) => setTyped(event.target.value)}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
            />
          </FieldControl>
          <FieldError>{errors.confirmation}</FieldError>
        </Field>
        <Field required>
          <FieldLabel>{t.deletePassword}</FieldLabel>
          <FieldControl>
            <PasswordInput name="password" autoComplete="current-password" />
          </FieldControl>
          <FieldError>{errors.password}</FieldError>
        </Field>
        <Turnstile />
      </Form>
      <AlertDialogFooter>
        <AlertDialogCancel disabled={pending}>{t.keepAccount}</AlertDialogCancel>
        {/* A submit button, not AlertDialogAction: that one would close before the answer. */}
        <Button
          type="submit"
          form={FORM_ID}
          intent="danger"
          disabled={pending || typed.trim().toLowerCase() !== email.toLowerCase()}
        >
          {pending ? t.deleting : t.deleteConfirm}
        </Button>
      </AlertDialogFooter>
    </>
  );
}

/** Deleting your own account for good, once your email address and password are typed. */
export function DeleteAccountDialog({ email, t }: { email: string; t: Dictionary["profile"] }) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button intent="danger">{t.deleteAccount}</Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogTitle>{t.deleteDialogTitle}</AlertDialogTitle>
        <AlertDialogDescription>{t.deleteDialogBody}</AlertDialogDescription>
        <DeleteAccountForm email={email} t={t} />
      </AlertDialogContent>
    </AlertDialog>
  );
}
