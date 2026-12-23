"use client";

import { PlusIcon } from "@nuvui/icons";
import {
  Alert,
  AlertDescription,
  Button,
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  Field,
  FieldControl,
  FieldDescription,
  FieldError,
  FieldLabel,
  Input,
  Spinner,
  toast,
} from "@nuvui/react";
import Form from "next/form";
import { useActionState, useEffect, useRef, useState } from "react";
import { Turnstile } from "@/shared/ui/turnstile/turnstile";
import { firstInvalidField } from "@/shared/validation/field-errors";
import { addTrustedOriginAction } from "../../actions/origins";
import { ADD_ORIGIN_FIELDS } from "../../schemas/origin";
import type { AddOriginState } from "../../types";
import "./add-origin-dialog.scss";
import { keepDialogOpen } from "@/shared/ui/keep-dialog-open";

const FORM_ID = "add-origin-form";

const EMPTY = { origin: "", label: "" };

const INITIAL: AddOriginState = { status: "editing", values: EMPTY, attempt: 0 };

/**
 * The form. Rendered inside DialogContent, which unmounts when the dialog closes, so every
 * opening starts empty. `onAdded` closes the dialog once the origin is in.
 */
function AddOriginPanel({ onAdded }: { onAdded: (origin: string) => void }) {
  const [state, formAction, pending] = useActionState(addTrustedOriginAction, INITIAL);
  const formRef = useRef<HTMLFormElement>(null);
  // The latest callback, so the effect below runs once per answer, not once per render: the
  // dialog re-renders this while it animates closed.
  const onAddedRef = useRef(onAdded);
  onAddedRef.current = onAdded;

  useEffect(() => {
    if (state.status === "added") {
      onAddedRef.current(state.origin);
      return;
    }
    if (!state.errors) return;
    const field = firstInvalidField(state.errors, ADD_ORIGIN_FIELDS);
    if (field) formRef.current?.querySelector<HTMLElement>(`[name="${field}"]`)?.focus();
  }, [state]);

  const values = state.status === "editing" ? state.values : EMPTY;
  const errors = state.status === "editing" ? state.errors : undefined;
  const formError = state.status === "editing" ? state.formError : undefined;
  return (
    <>
      <DialogHeader>
        <DialogTitle>Add a trusted origin</DialogTitle>
        <DialogDescription>
          A page on it may post to sign-in with people's cookies, and sign-in, email confirmation
          and password resets may send people back to it. Add only sites you run.
        </DialogDescription>
      </DialogHeader>
      <DialogBody>
        {/* Keyed by attempt: a failed attempt remounts it with what was typed. */}
        <Form
          key={state.attempt}
          ref={formRef}
          id={FORM_ID}
          action={formAction}
          className="add-origin-dialog__form"
          noValidate
        >
          {formError ? (
            <Alert intent="danger">
              <AlertDescription>{formError}</AlertDescription>
            </Alert>
          ) : null}
          <Field required>
            <FieldLabel>Origin</FieldLabel>
            <FieldControl>
              <Input
                name="origin"
                type="url"
                inputMode="url"
                defaultValue={values.origin}
                placeholder="https://app.example.com"
                autoComplete="off"
                spellCheck={false}
              />
            </FieldControl>
            <FieldDescription>
              The scheme, the host, and the port if it has one. No path, and no wildcard.
            </FieldDescription>
            <FieldError>{errors?.origin}</FieldError>
          </Field>
          <Field>
            <FieldLabel>Label</FieldLabel>
            <FieldControl>
              <Input name="label" defaultValue={values.label} autoComplete="off" />
            </FieldControl>
            <FieldDescription>What it is, such as "Billing app". Optional.</FieldDescription>
            <FieldError>{errors?.label}</FieldError>
          </Field>
          <Turnstile />
        </Form>
      </DialogBody>
      <DialogFooter>
        <DialogClose asChild>
          <Button intent="secondary">Cancel</Button>
        </DialogClose>
        {/* Outside the form in the page, and so tied to it by id. */}
        <Button type="submit" form={FORM_ID} disabled={pending}>
          {pending ? (
            <>
              <Spinner size="sm" label="" />
              Adding…
            </>
          ) : (
            "Add origin"
          )}
        </Button>
      </DialogFooter>
    </>
  );
}

export function AddOriginDialog() {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button>
          <PlusIcon size={16} />
          Add origin
        </Button>
      </DialogTrigger>
      <DialogContent onInteractOutside={keepDialogOpen}>
        <AddOriginPanel
          onAdded={(origin) => {
            setOpen(false);
            toast(`${origin} is trusted now.`, { intent: "success" });
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
