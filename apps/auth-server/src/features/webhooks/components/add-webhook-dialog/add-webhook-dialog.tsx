"use client";

import { PlusIcon } from "@nuvui/icons";
import {
  Alert,
  AlertDescription,
  Button,
  Checkbox,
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
  NativeSelect,
  Spinner,
  toast,
} from "@nuvui/react";
import Form from "next/form";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useId, useRef, useState } from "react";
import { keepDialogOpen } from "@/shared/ui/keep-dialog-open";
import { Turnstile } from "@/shared/ui/turnstile/turnstile";
import { firstInvalidField } from "@/shared/validation/field-errors";
import { addWebhookAction } from "../../actions/webhooks";
import { webhookPath } from "../../paths";
import { ADD_WEBHOOK_FIELDS } from "../../schemas/webhook";
import type {
  AddWebhookState,
  AddWebhookValues,
  EventPreviews,
  OrganizationChoice,
  ServiceChoice,
} from "../../types";
import { EventChoices } from "../event-choices/event-choices";
import { OrganizationScope } from "../organization-scope/organization-scope";
import "./add-webhook-dialog.scss";

const FORM_ID = "add-webhook-form";

const EMPTY: AddWebhookValues = {
  clientId: "",
  url: "",
  events: [],
  includePersonalData: false,
  organizationIds: [],
};

const INITIAL: AddWebhookState = { status: "editing", values: EMPTY, attempt: 0 };

type PanelProps = {
  services: ServiceChoice[];
  organizations: OrganizationChoice[];
  previews: EventPreviews;
  onAdded: (id: string) => void;
};

/** The form; DialogContent unmounts it on close, so each opening starts empty. */
function AddWebhookPanel({ services, organizations, previews, onAdded }: PanelProps) {
  const [state, formAction, pending] = useActionState(addWebhookAction, INITIAL);
  const formRef = useRef<HTMLFormElement>(null);
  const personalId = useId();
  const onAddedRef = useRef(onAdded);
  onAddedRef.current = onAdded;

  const values = state.status === "editing" ? state.values : EMPTY;
  const errors = state.status === "editing" ? state.errors : undefined;
  const formError = state.status === "editing" ? state.formError : undefined;
  const [personal, setPersonal] = useState(values.includePersonalData);

  useEffect(() => {
    if (state.status === "added") {
      onAddedRef.current(state.id);
      return;
    }
    setPersonal(state.values.includePersonalData);
    if (!state.errors) return;
    const field = firstInvalidField(state.errors, ADD_WEBHOOK_FIELDS);
    const target =
      field === "events"
        ? formRef.current?.querySelector<HTMLElement>('[name="events"]')
        : formRef.current?.querySelector<HTMLElement>(`[name="${field}"]`);
    target?.focus();
  }, [state]);

  return (
    <>
      <DialogHeader>
        <DialogTitle>Add a webhook</DialogTitle>
        <DialogDescription>
          Events are sent to the URL as Security Event Tokens, signed with this server's keys and
          addressed to the service's client ID. Saving sends a verification event first, and keeps
          the webhook only if the URL answers it with a 2xx status.
        </DialogDescription>
      </DialogHeader>
      <DialogBody>
        <Form
          key={state.attempt}
          ref={formRef}
          id={FORM_ID}
          action={formAction}
          className="add-webhook-dialog__form"
          noValidate
        >
          {formError ? (
            <Alert intent="danger">
              <AlertDescription>{formError}</AlertDescription>
            </Alert>
          ) : null}
          <Field required>
            <FieldLabel>Service</FieldLabel>
            <FieldControl>
              <NativeSelect name="clientId" defaultValue={values.clientId}>
                <option value="" disabled>
                  Choose a service
                </option>
                {services.map((service) => (
                  <option key={service.clientId} value={service.clientId}>
                    {service.name}
                  </option>
                ))}
              </NativeSelect>
            </FieldControl>
            <FieldDescription>
              The service that receives the events. Its client ID is each token's audience.
            </FieldDescription>
            <FieldError>{errors?.clientId}</FieldError>
          </Field>
          <Field required>
            <FieldLabel>URL</FieldLabel>
            <FieldControl>
              <Input
                name="url"
                type="url"
                inputMode="url"
                defaultValue={values.url}
                placeholder="https://billing.example.com/identity-events"
                autoComplete="off"
                spellCheck={false}
              />
            </FieldControl>
            <FieldDescription>
              https, on a public address. Redirects aren't followed.
            </FieldDescription>
            <FieldError>{errors?.url}</FieldError>
          </Field>
          <div className="add-webhook-dialog__personal">
            <Checkbox
              id={personalId}
              name="includePersonalData"
              checked={personal}
              onCheckedChange={(checked) => setPersonal(checked === true)}
            />
            <label htmlFor={personalId} className="add-webhook-dialog__personal-label">
              Include personal data
              <span className="add-webhook-dialog__hint">
                Adds the person's email, whether it's verified, and their name to account events.
                Without it, events carry ids only.
              </span>
            </label>
          </div>
          <OrganizationScope organizations={organizations} checked={values.organizationIds} />
          <EventChoices
            previews={previews}
            checked={values.events}
            personal={personal}
            error={errors?.events}
          />
          <Turnstile />
        </Form>
      </DialogBody>
      <DialogFooter>
        <DialogClose asChild>
          <Button intent="secondary">Cancel</Button>
        </DialogClose>
        <Button type="submit" form={FORM_ID} disabled={pending}>
          {pending ? (
            <>
              <Spinner size="sm" label="" />
              Verifying…
            </>
          ) : (
            "Add webhook"
          )}
        </Button>
      </DialogFooter>
    </>
  );
}

export function AddWebhookDialog({
  services,
  organizations,
  previews,
}: {
  services: ServiceChoice[];
  organizations: OrganizationChoice[];
  previews: EventPreviews;
}) {
  const [open, setOpen] = useState(false);
  const router = useRouter();
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button disabled={services.length === 0}>
          <PlusIcon size={16} />
          Add webhook
        </Button>
      </DialogTrigger>
      <DialogContent size="lg" onInteractOutside={keepDialogOpen}>
        <AddWebhookPanel
          services={services}
          organizations={organizations}
          previews={previews}
          onAdded={(id) => {
            setOpen(false);
            toast("The webhook answered the verification event and was saved.", {
              intent: "success",
            });
            router.push(webhookPath(id));
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
