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
  Textarea,
} from "@nuvui/react";
import Form from "next/form";
import Link from "next/link";
import { useActionState, useEffect, useRef } from "react";
import { Turnstile } from "@/shared/ui/turnstile/turnstile";
import { firstInvalidField } from "@/shared/validation/field-errors";
import { addProviderAction } from "../../actions/sso-providers";
import { ADD_OIDC_PROVIDER_FIELDS, MAX_SSO_DOMAINS } from "../../schemas/sso-provider";
import type { AddProviderState } from "../../types";
import "./add-provider-dialog.scss";

const FORM_ID = "add-sso-provider-form";

const INITIAL: AddProviderState = {
  status: "editing",
  attempt: 0,
  values: { name: "", issuer: "", clientId: "", domains: "" },
};

function AddProviderPanel() {
  const [state, formAction, pending] = useActionState(addProviderAction, INITIAL);
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (state.status !== "editing" || !state.errors) return;
    const field = firstInvalidField(state.errors, ADD_OIDC_PROVIDER_FIELDS);
    formRef.current?.querySelector<HTMLElement>(`[name="${field}"]`)?.focus();
  }, [state]);

  if (state.status === "added") {
    return (
      <>
        <DialogHeader>
          <DialogTitle>{state.name} is added</DialogTitle>
          <DialogDescription>
            Nobody signs in through it until its domains are verified. Its page has the DNS records
            to create, and the address to give the identity provider.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button asChild>
            <Link href={`/admin/sso/${state.providerId}`}>Open {state.name}</Link>
          </Button>
        </DialogFooter>
      </>
    );
  }

  const { values, errors, formError } = state;
  return (
    <>
      <DialogHeader>
        <DialogTitle>New identity provider</DialogTitle>
        <DialogDescription>
          A company's OpenID Connect provider, such as Okta, Entra ID or Google Workspace. Create an
          app there first: you'll need its client ID and secret.
        </DialogDescription>
      </DialogHeader>
      <DialogBody>
        <Form
          key={state.attempt}
          ref={formRef}
          id={FORM_ID}
          action={formAction}
          className="add-provider-dialog__form"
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
            <FieldDescription>
              The company's name. People see it on the sign-in page.
            </FieldDescription>
            <FieldError>{errors?.name}</FieldError>
          </Field>
          <Field required>
            <FieldLabel>Issuer</FieldLabel>
            <FieldControl>
              <Input
                name="issuer"
                type="url"
                defaultValue={values.issuer}
                autoComplete="off"
                spellCheck={false}
                placeholder="https://login.example.com"
              />
            </FieldControl>
            <FieldDescription>We read its endpoints from its discovery document.</FieldDescription>
            <FieldError>{errors?.issuer}</FieldError>
          </Field>
          <Field required>
            <FieldLabel>Client ID</FieldLabel>
            <FieldControl>
              <Input
                name="clientId"
                defaultValue={values.clientId}
                autoComplete="off"
                spellCheck={false}
              />
            </FieldControl>
            <FieldError>{errors?.clientId}</FieldError>
          </Field>
          <Field required>
            <FieldLabel>Client secret</FieldLabel>
            <FieldControl>
              <Input name="clientSecret" type="password" autoComplete="off" />
            </FieldControl>
            <FieldError>{errors?.clientSecret}</FieldError>
          </Field>
          <Field required>
            <FieldLabel>Email domains</FieldLabel>
            <FieldControl>
              <Textarea
                name="domains"
                defaultValue={values.domains}
                rows={2}
                spellCheck={false}
                autoCapitalize="none"
                placeholder="example.com"
              />
            </FieldControl>
            <FieldDescription>
              Up to {MAX_SSO_DOMAINS}, one per line. People with these addresses sign in through
              this provider, once each domain is verified.
            </FieldDescription>
            <FieldError>{errors?.domains}</FieldError>
          </Field>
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
              Adding…
            </>
          ) : (
            "Add provider"
          )}
        </Button>
      </DialogFooter>
    </>
  );
}

export function AddProviderDialog() {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button>
          <PlusIcon size={16} />
          New provider
        </Button>
      </DialogTrigger>
      <DialogContent>
        <AddProviderPanel />
      </DialogContent>
    </Dialog>
  );
}
