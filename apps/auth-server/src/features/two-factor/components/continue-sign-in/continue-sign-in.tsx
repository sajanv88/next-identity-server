"use client";

import { Alert, AlertActions, AlertDescription, AlertTitle, Button } from "@nuvui/react";
import Form from "next/form";
import { useActionState } from "react";
import type { Dictionary } from "@/shared/i18n/dictionaries";
import { LeavingFor } from "@/shared/ui/leaving-for/leaving-for";
import { continueSignInAction } from "../../actions/continue";
import type { ContinueSignInState } from "../../types";

const INITIAL: ContinueSignInState = { status: "ready", attempt: 0 };

/**
 * Back to the app whose sign-in sent someone here to set up two-factor, once it's on. A form:
 * it works without JavaScript, and the server decides where it goes.
 */
export function ContinueSignIn({
  oidcQuery,
  t,
}: {
  oidcQuery: string;
  t: Dictionary["twoFactorSettings"];
}) {
  const [state, formAction, pending] = useActionState(continueSignInAction, INITIAL);
  if (state.status === "leaving") return <LeavingFor url={state.url} />;
  return (
    <Alert intent={state.notYet ? "warning" : "success"} role="status">
      <AlertTitle>{state.notYet ? t.continueTitleNotYet : t.continueTitleOn}</AlertTitle>
      <AlertDescription>{state.notYet ? t.continueBodyNotYet : t.continueBodyOn}</AlertDescription>
      <AlertActions>
        <Form action={formAction}>
          <input type="hidden" name="oidcQuery" value={oidcQuery} />
          <Button type="submit" size="sm" disabled={pending}>
            {pending ? t.continuing : t.continueToApp}
          </Button>
        </Form>
      </AlertActions>
    </Alert>
  );
}
