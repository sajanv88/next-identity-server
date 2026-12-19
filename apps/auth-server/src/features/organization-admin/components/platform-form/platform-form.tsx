"use client";

import {
  Field,
  FieldControl,
  FieldDescription,
  FieldLabel,
  NativeSelect,
  toast,
} from "@nuvui/react";
import { useActionState, useEffect, useRef } from "react";
import { AuthForm, SubmitButton } from "@/shared/ui/auth-form/auth-form";
import { choosePlatformAction } from "../../actions/organizations";
import type { PlatformView } from "../../server/organizations";
import type { PlatformState } from "../../types";
import "./platform-form.scss";

const INITIAL: PlatformState = { attempt: 0, saved: false, moved: 0 };

function movedText(moved: number) {
  if (moved === 0) return "";
  return moved === 1 ? " One organization moved to it." : ` ${moved} organizations moved to it.`;
}

/** Which service is the platform: a select of the admins' services, or none. */
export function PlatformForm({ current, candidates, organizations }: PlatformView) {
  const [state, action, pending] = useActionState(choosePlatformAction, INITIAL);
  const announced = useRef(0);
  useEffect(() => {
    if (state.attempt === announced.current) return;
    announced.current = state.attempt;
    if (state.saved) {
      toast(
        `Platform saved. This server uses it now; other servers within 30 seconds.${movedText(state.moved)}`,
        { intent: "success" },
      );
    } else if (state.problem) {
      toast("Platform not saved", { intent: "danger", description: state.problem });
    }
  }, [state]);
  return (
    <AuthForm key={state.attempt} action={action}>
      <Field>
        <FieldLabel>Platform client</FieldLabel>
        <FieldControl>
          <NativeSelect name="clientId" defaultValue={current ?? ""}>
            <option value="">None: the organization API answers nobody</option>
            {candidates.map((client) => (
              <option
                key={client.clientId}
                value={client.clientId}
                // The current one stays choosable, or the form would send none in its place.
                disabled={client.disabled && client.clientId !== current}
              >
                {client.name} ({client.clientId}){client.disabled ? ", disabled" : ""}
              </option>
            ))}
          </NativeSelect>
        </FieldControl>
        <FieldDescription>
          {organizations === 0
            ? "A service from OIDC clients. Only it may use the organization API, whatever scopes another client holds."
            : `The platform's ${organizations === 1 ? "organization moves" : `${organizations} organizations move`} with it to the client you choose, so it keeps them when it changes its credentials.`}
        </FieldDescription>
      </Field>
      <div className="platform-form__actions">
        <SubmitButton pending={pending} pendingLabel="Saving…" fill={false}>
          Save
        </SubmitButton>
      </div>
    </AuthForm>
  );
}
