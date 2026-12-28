"use client";

import Form from "next/form";
import { useActionState } from "react";
import type { Dictionary } from "@/shared/i18n/dictionaries";
import { AuthForm, SubmitButton } from "@/shared/ui/auth-form/auth-form";
import { LeavingFor } from "@/shared/ui/leaving-for/leaving-for";
import { anotherAccountAction, selectAccountAction } from "../../actions/select-account";
import type { SelectAccountState } from "../../types";
import "./select-account-form.scss";

const INITIAL: SelectAccountState = { status: "choosing", attempt: 0 };

/** Continue as the account signed in, or sign out and use another. Both work without JavaScript. */
export function SelectAccountForm({
  continueLabel,
  oidcQuery,
  t,
}: {
  /** "Continue as Ada Lovelace". */
  continueLabel: string;
  oidcQuery: string;
  t: Dictionary["selectAccount"];
}) {
  const [state, action, pending] = useActionState(selectAccountAction, INITIAL);
  if (state.status === "leaving") return <LeavingFor url={state.url} />;

  return (
    <div className="select-account-form">
      <AuthForm key={state.attempt} action={action}>
        <input type="hidden" name="oidcQuery" value={oidcQuery} />
        <SubmitButton pending={pending} pendingLabel={t.continuing}>
          {continueLabel}
        </SubmitButton>
      </AuthForm>
      <Form action={anotherAccountAction} className="select-account-form__other">
        <input type="hidden" name="oidcQuery" value={oidcQuery} />
        <SubmitButton pending={false} pendingLabel="" intent="secondary">
          {t.useAnotherAccount}
        </SubmitButton>
      </Form>
    </div>
  );
}
