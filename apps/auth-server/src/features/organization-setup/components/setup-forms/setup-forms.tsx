"use client";

import {
  Alert,
  AlertDescription,
  Button,
  Checkbox,
  ChoiceCardDescription,
  ChoiceCardTitle,
  Field,
  FieldControl,
  FieldDescription,
  FieldError,
  FieldLabel,
  Input,
  RadioCard,
  RadioGroup,
  Spinner,
  Textarea,
  toast,
} from "@nuvui/react";
import Form from "next/form";
import { type ReactNode, useActionState, useEffect, useRef, useState } from "react";
import { CopyableValue } from "@/shared/ui/copyable-value/copyable-value";
import { LeavingFor } from "@/shared/ui/leaving-for/leaving-for";
import { Turnstile } from "@/shared/ui/turnstile/turnstile";
import { firstInvalidField } from "@/shared/validation/field-errors";
import {
  addProviderAction,
  checkRecordsAction,
  requireSsoAction,
  testProviderAction,
  turnOnAction,
} from "../../actions/setup";
import type { SetupView } from "../../server/setup";
import type { SetupFormState } from "../../types";
import "./setup-forms.scss";

const INITIAL: SetupFormState = { attempt: 0 };

type Action = (previous: SetupFormState, form: FormData) => Promise<SetupFormState>;

/** What came back: a problem above the form, a notice, or a toast once it's done. */
function useSetupAction(action: Action, done: string) {
  const [state, run, pending] = useActionState(action, INITIAL);
  const announced = useRef(0);
  useEffect(() => {
    if (state.attempt === announced.current) return;
    announced.current = state.attempt;
    if (state.done) toast(done, { intent: "success" });
  }, [state, done]);
  return { state, run, pending };
}

function Problems({ state }: { state: SetupFormState }) {
  if (state.formError) {
    return (
      <Alert intent="danger">
        <AlertDescription>{state.formError}</AlertDescription>
      </Alert>
    );
  }
  if (state.notice) {
    return (
      <Alert intent="warning" role="status">
        <AlertDescription>{state.notice}</AlertDescription>
      </Alert>
    );
  }
  return null;
}

function Submit({
  pending,
  pendingLabel,
  intent = "primary",
  disabled = false,
  children,
}: {
  pending: boolean;
  pendingLabel: string;
  intent?: "primary" | "secondary";
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <Button type="submit" intent={intent} disabled={pending || disabled}>
      {pending ? (
        <>
          <Spinner size="sm" label="" />
          {pendingLabel}
        </>
      ) : (
        children
      )}
    </Button>
  );
}

export function CheckRecordsForm() {
  const { state, run, pending } = useSetupAction(checkRecordsAction, "Every domain is proven.");
  return (
    <Form action={run} className="setup-forms__form">
      <Problems state={state} />
      <div>
        <Submit pending={pending} pendingLabel="Checking…" intent="secondary">
          Check the records
        </Submit>
      </div>
    </Form>
  );
}

type Next = SetupView["next"];

const ADD_FIELDS = ["name", "issuer", "clientId", "clientSecret", "metadataUrl"] as const;

/** Its company's identity provider: what the IdP needs first, then what it gives back. */
export function AddProviderForm({
  next,
  organizationName,
}: {
  next: Next;
  organizationName: string;
}) {
  const { state, run, pending } = useSetupAction(addProviderAction, "Identity provider added.");
  const [protocol, setProtocol] = useState("oidc");
  const errors = state.errors ?? {};
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    const field = firstInvalidField(state.errors ?? {}, ADD_FIELDS);
    formRef.current?.querySelector<HTMLElement>(`[name="${field}"]`)?.focus();
  }, [state]);
  return (
    <Form ref={formRef} key={state.attempt} action={run} className="setup-forms__form" noValidate>
      <input type="hidden" name="providerId" value={next.providerId} />
      <Problems state={state} />
      <Field required>
        <FieldLabel asChild>
          <span>Protocol</span>
        </FieldLabel>
        <FieldControl>
          <RadioGroup
            name="protocol"
            value={protocol}
            onValueChange={setProtocol}
            className="setup-forms__protocols"
          >
            <RadioCard value="oidc">
              <ChoiceCardTitle>OpenID Connect</ChoiceCardTitle>
              <ChoiceCardDescription>With a client ID and secret.</ChoiceCardDescription>
            </RadioCard>
            <RadioCard value="saml">
              <ChoiceCardTitle>SAML</ChoiceCardTitle>
              <ChoiceCardDescription>With your provider's metadata.</ChoiceCardDescription>
            </RadioCard>
          </RadioGroup>
        </FieldControl>
      </Field>
      <div className="setup-forms__addresses">
        <p className="setup-forms__hint">
          {protocol === "saml"
            ? "First, create a SAML app in your identity provider with these:"
            : "First, create an OpenID Connect app (a web app) in your identity provider with this redirect URI:"}
        </p>
        {protocol === "saml" ? (
          <>
            <CopyableValue label="the reply (ACS) URL" value={next.acsUrl} />
            <CopyableValue label="the entity ID" value={next.entityId} />
          </>
        ) : (
          <CopyableValue label="the redirect URI" value={next.redirectUri} />
        )}
      </div>
      <Field required>
        <FieldLabel>Name</FieldLabel>
        <FieldControl>
          <Input name="name" defaultValue={organizationName} autoComplete="off" />
        </FieldControl>
        <FieldDescription>People see it on the sign-in page.</FieldDescription>
        <FieldError>{errors.name}</FieldError>
      </Field>
      {protocol === "saml" ? (
        <>
          <Field>
            <FieldLabel>Metadata URL</FieldLabel>
            <FieldControl>
              <Input
                name="metadataUrl"
                type="url"
                autoComplete="off"
                spellCheck={false}
                placeholder="https://login.example.com/saml/metadata"
              />
            </FieldControl>
            <FieldError>{errors.metadataUrl}</FieldError>
          </Field>
          <Field>
            <FieldLabel>Or the metadata XML</FieldLabel>
            <FieldControl>
              <Textarea
                name="metadataXml"
                rows={4}
                spellCheck={false}
                autoCapitalize="none"
                className="setup-forms__xml"
              />
            </FieldControl>
            <FieldDescription>From the SAML app you created.</FieldDescription>
            <FieldError>{errors.metadataXml}</FieldError>
          </Field>
        </>
      ) : (
        <>
          <Field required>
            <FieldLabel>Issuer</FieldLabel>
            <FieldControl>
              <Input
                name="issuer"
                type="url"
                autoComplete="off"
                spellCheck={false}
                placeholder="https://login.example.com"
              />
            </FieldControl>
            <FieldDescription>We read its endpoints from its discovery document.</FieldDescription>
            <FieldError>{errors.issuer}</FieldError>
          </Field>
          <Field required>
            <FieldLabel>Client ID</FieldLabel>
            <FieldControl>
              <Input name="clientId" autoComplete="off" spellCheck={false} />
            </FieldControl>
            <FieldError>{errors.clientId}</FieldError>
          </Field>
          <Field required>
            <FieldLabel>Client secret</FieldLabel>
            <FieldControl>
              <Input name="clientSecret" type="password" autoComplete="off" />
            </FieldControl>
            <FieldError>{errors.clientSecret}</FieldError>
          </Field>
        </>
      )}
      <Turnstile />
      <div>
        <Submit pending={pending} pendingLabel="Adding…">
          Add identity provider
        </Submit>
      </div>
    </Form>
  );
}

/** A test sign-in through it, before it's on: the browser goes to the identity provider. */
export function TestSignInForm({ providerId, ready }: { providerId: string; ready: boolean }) {
  const [state, run, pending] = useActionState(testProviderAction, INITIAL);
  if (state.leavingFor) {
    return <LeavingFor url={state.leavingFor} title="Going to your identity provider" />;
  }
  return (
    <Form action={run} className="setup-forms__form">
      <input type="hidden" name="providerId" value={providerId} />
      <Problems state={state} />
      <Turnstile />
      <div>
        <Submit pending={pending} pendingLabel="Starting…" intent="secondary" disabled={!ready}>
          Test sign-in
        </Submit>
      </div>
    </Form>
  );
}

export function TurnOnForm({ providerId, ready }: { providerId: string; ready: boolean }) {
  const { state, run, pending } = useSetupAction(turnOnAction, "Your identity provider is on.");
  return (
    <Form action={run} className="setup-forms__form">
      <input type="hidden" name="providerId" value={providerId} />
      <Problems state={state} />
      <div>
        <Submit pending={pending} pendingLabel="Turning on…" disabled={!ready}>
          Turn on
        </Submit>
      </div>
    </Form>
  );
}

export function RequireSsoForm({
  requireSso,
  ready,
  organizationName,
}: {
  requireSso: boolean;
  ready: boolean;
  organizationName: string;
}) {
  const { state, run, pending } = useSetupAction(requireSsoAction, "Saved.");
  return (
    <Form key={state.attempt} action={run} className="setup-forms__form">
      <Problems state={state} />
      <div className="setup-forms__option">
        <Checkbox
          id="setup-require-sso"
          name="requireSso"
          defaultChecked={requireSso}
          disabled={!ready && !requireSso}
          aria-describedby="setup-require-sso-hint"
        />
        <div>
          <label htmlFor="setup-require-sso" className="setup-forms__label">
            Require single sign-on
          </label>
          <p id="setup-require-sso-hint" className="setup-forms__hint">
            People with an address at {organizationName}'s domains can't sign in any other way. The
            server's own admins always can, so an outage can't lock everyone out.
          </p>
        </div>
      </div>
      <div>
        <Submit pending={pending} pendingLabel="Saving…" disabled={!ready && !requireSso}>
          Save
        </Submit>
      </div>
    </Form>
  );
}
