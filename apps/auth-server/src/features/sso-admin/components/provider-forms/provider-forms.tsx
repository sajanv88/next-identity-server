"use client";

import {
  Alert,
  AlertDescription,
  Button,
  Checkbox,
  Field,
  FieldControl,
  FieldDescription,
  FieldError,
  FieldLabel,
  Input,
  Textarea,
  toast,
} from "@nuvui/react";
import Form from "next/form";
import { useActionState, useEffect, useRef } from "react";
import { Turnstile } from "@/shared/ui/turnstile/turnstile";
import {
  replaceMetadataAction,
  rotateSecretAction,
  saveDomainsAction,
  saveSettingsAction,
  verifyDomainsAction,
} from "../../actions/sso-providers";
import { MAX_SSO_DOMAINS } from "../../schemas/sso-provider";
import type { ProviderFormState, SsoProviderView } from "../../types";
import "./provider-forms.scss";

const INITIAL: ProviderFormState = { attempt: 0 };

/** Says once that a save worked: the page itself refreshes with what was saved. */
function useSaved(state: ProviderFormState, message: string) {
  const handled = useRef(0);
  useEffect(() => {
    if (!state.done || handled.current === state.attempt) return;
    handled.current = state.attempt;
    toast(message, { intent: "success" });
  }, [state, message]);
}

function FormError({ state }: { state: ProviderFormState }) {
  return state.formError ? (
    <Alert intent="danger">
      <AlertDescription>{state.formError}</AlertDescription>
    </Alert>
  ) : null;
}

export function VerifyDomainsForm({ providerId }: { providerId: string }) {
  const [state, action, pending] = useActionState(verifyDomainsAction, INITIAL);
  useSaved(state, "Domains verified");
  return (
    <Form action={action} className="provider-forms__form">
      <input type="hidden" name="providerId" value={providerId} />
      <FormError state={state} />
      {state.notice ? (
        <Alert intent="warning" role="status">
          <AlertDescription>{state.notice}</AlertDescription>
        </Alert>
      ) : null}
      <div>
        <Button type="submit" disabled={pending}>
          {pending ? "Checking…" : "Check the records"}
        </Button>
      </div>
    </Form>
  );
}

export function DomainsForm({ providerId, domains }: { providerId: string; domains: string[] }) {
  const [state, action, pending] = useActionState(saveDomainsAction, INITIAL);
  useSaved(state, "Domains saved. Check their records again.");
  return (
    <Form key={state.attempt} action={action} className="provider-forms__form" noValidate>
      <input type="hidden" name="providerId" value={providerId} />
      <FormError state={state} />
      <Field required>
        <FieldLabel>Email domains</FieldLabel>
        <FieldControl>
          <Textarea
            name="domains"
            defaultValue={domains.join("\n")}
            rows={2}
            spellCheck={false}
            autoCapitalize="none"
          />
        </FieldControl>
        <FieldDescription>
          Up to {MAX_SSO_DOMAINS}, one per line. A change has to be verified again before anyone
          signs in.
        </FieldDescription>
        <FieldError>{state.errors?.domains}</FieldError>
      </Field>
      <Turnstile />
      <div>
        <Button type="submit" intent="secondary" disabled={pending}>
          {pending ? "Saving…" : "Save domains"}
        </Button>
      </div>
    </Form>
  );
}

function Option({
  name,
  label,
  hint,
  defaultChecked,
  disabled = false,
}: {
  name: string;
  label: string;
  hint: string;
  defaultChecked: boolean;
  disabled?: boolean;
}) {
  const id = `sso-${name}`;
  return (
    <div className="provider-forms__option">
      <Checkbox
        id={id}
        name={name}
        defaultChecked={defaultChecked}
        disabled={disabled}
        aria-describedby={`${id}-hint`}
      />
      <div>
        <label htmlFor={id} className="provider-forms__label">
          {label}
        </label>
        <p id={`${id}-hint`} className="provider-forms__hint">
          {hint}
        </p>
      </div>
    </div>
  );
}

export function SettingsForm({ provider }: { provider: SsoProviderView }) {
  const [state, action, pending] = useActionState(saveSettingsAction, INITIAL);
  useSaved(state, "Settings saved");
  return (
    <Form key={state.attempt} action={action} className="provider-forms__form" noValidate>
      <input type="hidden" name="providerId" value={provider.providerId} />
      <FormError state={state} />
      <Field required>
        <FieldLabel>Name</FieldLabel>
        <FieldControl>
          <Input name="name" defaultValue={provider.name} autoComplete="off" />
        </FieldControl>
        <FieldError>{state.errors?.name}</FieldError>
      </Field>
      <Option
        name="enabled"
        label="Enabled"
        hint="Turning it off ends every session that came through it, and those people's apps' access."
        defaultChecked={!provider.disabled}
      />
      <Option
        name="enforced"
        label="Require single sign-on"
        hint={
          provider.organization?.fromPlatform
            ? `The platform sets this for ${provider.organization.name}.`
            : `For ${provider.organization?.name ?? "this organization"}: people at its domains can't sign in any other way, whichever of its providers they use. Admins always can, so an outage can't lock everyone out.`
        }
        defaultChecked={provider.enforced}
        disabled={provider.organization?.fromPlatform === true}
      />
      <Option
        name="requireTwoFactor"
        label="Require two-factor"
        hint={
          provider.organization?.fromPlatform
            ? `The platform sets this for ${provider.organization.name}.`
            : `For ${provider.organization?.name ?? "this organization"}: people at its verified domains must set up two-factor, unless they sign in through its single sign-on.`
        }
        defaultChecked={provider.requireTwoFactor}
        disabled={provider.organization?.fromPlatform === true}
      />
      <Option
        name="allowSignUp"
        label="Create accounts on first sign-in"
        hint="Off: only people who already have an account here can sign in through it."
        defaultChecked={provider.allowSignUp}
      />
      <Turnstile />
      <div>
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : "Save"}
        </Button>
      </div>
    </Form>
  );
}

export function SecretForm({ providerId }: { providerId: string }) {
  const [state, action, pending] = useActionState(rotateSecretAction, INITIAL);
  useSaved(state, "Client secret replaced");
  return (
    <Form key={state.attempt} action={action} className="provider-forms__form" noValidate>
      <input type="hidden" name="providerId" value={providerId} />
      <FormError state={state} />
      <Field required>
        <FieldLabel>New client secret</FieldLabel>
        <FieldControl>
          <Input name="clientSecret" type="password" autoComplete="off" />
        </FieldControl>
        <FieldDescription>
          When the identity provider gives you a new one. It's never shown again.
        </FieldDescription>
        <FieldError>{state.errors?.clientSecret}</FieldError>
      </Field>
      <Turnstile />
      <div>
        <Button type="submit" intent="secondary" disabled={pending}>
          {pending ? "Saving…" : "Replace the secret"}
        </Button>
      </div>
    </Form>
  );
}

export function MetadataForm({ providerId }: { providerId: string }) {
  const [state, action, pending] = useActionState(replaceMetadataAction, INITIAL);
  useSaved(state, "Metadata replaced");
  return (
    <Form key={state.attempt} action={action} className="provider-forms__form" noValidate>
      <input type="hidden" name="providerId" value={providerId} />
      <FormError state={state} />
      <Field>
        <FieldLabel>New metadata URL</FieldLabel>
        <FieldControl>
          <Input name="metadataUrl" type="url" autoComplete="off" spellCheck={false} />
        </FieldControl>
        <FieldError>{state.errors?.metadataUrl}</FieldError>
      </Field>
      <Field>
        <FieldLabel>Or the metadata XML</FieldLabel>
        <FieldControl>
          <Textarea
            name="metadataXml"
            rows={4}
            spellCheck={false}
            autoCapitalize="none"
            className="provider-forms__xml"
          />
        </FieldControl>
        <FieldDescription>
          When the identity provider changes its signing certificate. It must be the same provider.
        </FieldDescription>
        <FieldError>{state.errors?.metadataXml}</FieldError>
      </Field>
      <Turnstile />
      <div>
        <Button type="submit" intent="secondary" disabled={pending}>
          {pending ? "Saving…" : "Replace the metadata"}
        </Button>
      </div>
    </Form>
  );
}
