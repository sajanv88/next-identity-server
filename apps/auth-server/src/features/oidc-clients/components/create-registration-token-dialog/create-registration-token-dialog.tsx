"use client";

import { PlusIcon } from "@nuvui/icons";
import {
  Alert,
  AlertDescription,
  AlertTitle,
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
  NumberField,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Spinner,
} from "@nuvui/react";
import Form from "next/form";
import { useActionState, useEffect, useRef } from "react";
import { CopyableValue } from "@/shared/ui/copyable-value/copyable-value";
import { Turnstile } from "@/shared/ui/turnstile/turnstile";
import { firstInvalidField } from "@/shared/validation/field-errors";
import { createRegistrationTokenAction } from "../../actions/registration-tokens";
import {
  CREATE_REGISTRATION_TOKEN_FIELDS,
  MAX_TOKEN_REGISTRATIONS,
  TOKEN_LIFETIMES,
} from "../../schemas/registration-token";
import type { CreateRegistrationTokenState } from "../../types";
import "./create-registration-token-dialog.scss";
import { keepDialogOpen } from "@/shared/ui/keep-dialog-open";

const FORM_ID = "create-registration-token-form";

const INITIAL: CreateRegistrationTokenState = {
  status: "editing",
  values: { name: "", lifetime: "7", maxRegistrations: "10" },
  attempt: 0,
};

const LIFETIME_NAMES: Record<(typeof TOKEN_LIFETIMES)[number], string> = {
  "1": "1 day",
  "7": "7 days",
  "30": "30 days",
  "90": "90 days",
};

const expires = new Intl.DateTimeFormat("en", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

/** Where focus goes for a field that's wrong: the select's trigger, the number's input. */
const FOCUS_TARGETS = {
  name: '[name="name"]',
  lifetime: '[role="combobox"]',
  maxRegistrations: '[role="spinbutton"]',
} as const;

/**
 * The form, then the new token, this once. Rendered inside DialogContent, which unmounts when
 * the dialog closes, so every opening starts with an empty form.
 */
function CreateRegistrationTokenPanel() {
  const [state, formAction, pending] = useActionState(createRegistrationTokenAction, INITIAL);
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (state.status !== "editing" || !state.errors) return;
    const field = firstInvalidField(state.errors, CREATE_REGISTRATION_TOKEN_FIELDS);
    if (field) formRef.current?.querySelector<HTMLElement>(FOCUS_TARGETS[field])?.focus();
  }, [state]);

  if (state.status === "created") {
    return (
      <>
        <DialogHeader>
          <DialogTitle>{state.name} is ready</DialogTitle>
          <DialogDescription>
            The client sends it as a Bearer token when it registers. It works until{" "}
            {expires.format(new Date(state.expiresAt))} UTC.
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="create-registration-token-dialog__created">
          <CopyableValue value={state.token} label="Registration token" />
          <Alert intent="warning">
            <AlertTitle>Copy the token now</AlertTitle>
            <AlertDescription>
              Only its hash is stored, so it can't be shown again. If it's lost, revoke it and make
              another.
            </AlertDescription>
          </Alert>
        </DialogBody>
        <DialogFooter>
          <DialogClose asChild>
            <Button>Done</Button>
          </DialogClose>
        </DialogFooter>
      </>
    );
  }

  const { values, errors, formError } = state;
  const lifetime = TOKEN_LIFETIMES.find((days) => days === values.lifetime) ?? "7";
  const registrations = Number.parseInt(values.maxRegistrations, 10);
  return (
    <>
      <DialogHeader>
        <DialogTitle>New registration token</DialogTitle>
        <DialogDescription>
          For whoever sets up an MCP client: it lets the client register itself here. Each client it
          registers asks people for consent, and gets tokens only for the MCP servers.
        </DialogDescription>
      </DialogHeader>
      <DialogBody>
        {/* Keyed by attempt: a failed attempt remounts it with what was typed. */}
        <Form
          key={state.attempt}
          ref={formRef}
          id={FORM_ID}
          action={formAction}
          className="create-registration-token-dialog__form"
          noValidate
        >
          {formError ? (
            <Alert intent="danger">
              <AlertDescription>{formError}</AlertDescription>
            </Alert>
          ) : null}
          <Field required>
            <FieldLabel>Name</FieldLabel>
            <FieldControl>
              <Input name="name" defaultValue={values.name} autoComplete="off" />
            </FieldControl>
            <FieldDescription>Who or what it's for, so you know which to revoke.</FieldDescription>
            <FieldError>{errors?.name}</FieldError>
          </Field>
          <Field required>
            <FieldLabel>Lasts for</FieldLabel>
            <Select name="lifetime" defaultValue={lifetime} required>
              {/* The control is the trigger, so that's what the field wraps. */}
              <FieldControl>
                <SelectTrigger className="create-registration-token-dialog__select">
                  <SelectValue />
                </SelectTrigger>
              </FieldControl>
              <SelectContent>
                {TOKEN_LIFETIMES.map((days) => (
                  <SelectItem key={days} value={days}>
                    {LIFETIME_NAMES[days]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <FieldError>{errors?.lifetime}</FieldError>
          </Field>
          <Field required>
            <FieldLabel>Clients it may register</FieldLabel>
            <FieldControl>
              <NumberField
                name="maxRegistrations"
                defaultValue={Number.isNaN(registrations) ? 10 : registrations}
                min={1}
                max={MAX_TOKEN_REGISTRATIONS}
                format={{ locale: "en-US" }}
              />
            </FieldControl>
            <FieldDescription>
              From 1 to {MAX_TOKEN_REGISTRATIONS}. Some clients, Cursor among them, register again
              each time they reconnect, so leave room.
            </FieldDescription>
            <FieldError>{errors?.maxRegistrations}</FieldError>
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
              Creating…
            </>
          ) : (
            "Create token"
          )}
        </Button>
      </DialogFooter>
    </>
  );
}

export function CreateRegistrationTokenDialog() {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button intent="secondary">
          <PlusIcon size={16} />
          New token
        </Button>
      </DialogTrigger>
      <DialogContent onInteractOutside={keepDialogOpen}>
        <CreateRegistrationTokenPanel />
      </DialogContent>
    </Dialog>
  );
}
