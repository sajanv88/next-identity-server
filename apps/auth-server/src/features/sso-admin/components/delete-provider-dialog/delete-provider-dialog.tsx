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
  FieldError,
  FieldLabel,
  Input,
  toast,
} from "@nuvui/react";
import Form from "next/form";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useRef, useState } from "react";
import { Turnstile } from "@/shared/ui/turnstile/turnstile";
import { deleteProviderAction } from "../../actions/sso-providers";
import type { ProviderFormState } from "../../types";
import "./delete-provider-dialog.scss";

const FORM_ID = "delete-sso-provider-form";

const INITIAL: ProviderFormState = { attempt: 0 };

function DeleteForm({ providerId, name }: { providerId: string; name: string }) {
  const [state, formAction, pending] = useActionState(deleteProviderAction, INITIAL);
  const [typed, setTyped] = useState("");
  const router = useRouter();
  const handled = useRef(0);

  useEffect(() => {
    if (!state.done || handled.current === state.attempt) return;
    handled.current = state.attempt;
    toast(`${name} was deleted`);
    router.replace("/admin/sso");
  }, [state, name, router]);

  return (
    <>
      <Form id={FORM_ID} action={formAction} className="delete-provider-dialog__form" noValidate>
        <input type="hidden" name="providerId" value={providerId} />
        {state.formError ? (
          <Alert intent="danger">
            <AlertDescription>{state.formError}</AlertDescription>
          </Alert>
        ) : null}
        <Field required>
          <FieldLabel>
            Type <span className="delete-provider-dialog__code">{name}</span> to confirm
          </FieldLabel>
          <FieldControl>
            <Input
              name="confirmation"
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              autoComplete="off"
              spellCheck={false}
            />
          </FieldControl>
          <FieldError>{state.errors?.confirmation}</FieldError>
        </Field>
        <Turnstile />
      </Form>
      <AlertDialogFooter>
        <AlertDialogCancel disabled={pending}>Keep it</AlertDialogCancel>
        <Button
          type="submit"
          form={FORM_ID}
          intent="danger"
          disabled={pending || typed.trim().toLowerCase() !== name.trim().toLowerCase()}
        >
          {pending ? "Deleting…" : "Delete the provider"}
        </Button>
      </AlertDialogFooter>
    </>
  );
}

export function DeleteProviderDialog({ providerId, name }: { providerId: string; name: string }) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button intent="danger" size="sm">
          Delete
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogTitle>Delete {name}?</AlertDialogTitle>
        <AlertDialogDescription>
          Everyone signed in through it is signed out, their apps lose access, and their accounts no
          longer sign in this way. The accounts stay. This can't be undone.
        </AlertDialogDescription>
        <DeleteForm providerId={providerId} name={name} />
      </AlertDialogContent>
    </AlertDialog>
  );
}
