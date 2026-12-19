"use client";

import { Alert, AlertDescription, Button, Separator } from "@nuvui/react";
import { useActionState } from "react";
import type { Dictionary } from "@/shared/i18n/dictionaries";
import { format } from "@/shared/i18n/format";
import { AuthForm } from "@/shared/ui/auth-form/auth-form";
import { LeavingFor } from "@/shared/ui/leaving-for/leaving-for";
import { Turnstile } from "@/shared/ui/turnstile/turnstile";
import { organizationSignInAction } from "../../actions/organization-sign-in";
import type { OrganizationSignInContext, OrganizationSignInState } from "../../types";
import "./organization-sign-in.scss";

const INITIAL: OrganizationSignInState = { status: "idle", attempt: 0 };

export function OrganizationSignInForm({
  name,
  oidcQuery,
  t,
}: Omit<OrganizationSignInContext, "signIn"> & { t: Dictionary["organizationSignIn"] }) {
  const [state, action, pending] = useActionState(organizationSignInAction, INITIAL);

  if (state.status === "leaving") {
    return (
      <div className="organization-sign-in">
        <LeavingFor
          url={state.url}
          title={format(t.takingYouTo, { provider: state.providerName })}
        />
      </div>
    );
  }

  return (
    <div className="organization-sign-in">
      {state.status === "failed" ? (
        <Alert intent="danger">
          <AlertDescription>{state.message}</AlertDescription>
        </Alert>
      ) : null}
      <AuthForm key={state.attempt} action={action}>
        <input type="hidden" name="oidcQuery" value={oidcQuery} />
        <Turnstile />
        <Button
          type="submit"
          intent="primary"
          disabled={pending}
          className="organization-sign-in__button"
        >
          {format(t.signInWith, { organization: name })}
        </Button>
      </AuthForm>
      <div className="organization-sign-in__or">
        <Separator decorative />
        <span>{t.or}</span>
        <Separator decorative />
      </div>
    </div>
  );
}
