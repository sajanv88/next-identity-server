"use client";

import { Alert, AlertActions, AlertDescription, AlertTitle, Button } from "@nuvui/react";
import Form from "next/form";
import { useActionState } from "react";
import type { Dictionary } from "@/shared/i18n/dictionaries";
import { rich } from "@/shared/i18n/rich";
import { AuthForm, SubmitButton } from "@/shared/ui/auth-form/auth-form";
import { LeavingFor } from "@/shared/ui/leaving-for/leaving-for";
import { TextSubmit } from "@/shared/ui/text-link/text-link";
import { consentAction, switchAccountAction } from "../../actions/consent";
import type { ConsentProblem, ConsentState } from "../../types";
import "./consent-form.scss";

type ConsentStrings = Dictionary["consent"];

function Problem({
  problem,
  restartUrl,
  t,
}: {
  problem: ConsentProblem;
  restartUrl?: string;
  t: ConsentStrings;
}) {
  if (problem.kind === "message") {
    return (
      <Alert intent="danger">
        <AlertDescription>{problem.text}</AlertDescription>
      </Alert>
    );
  }
  return (
    <Alert intent="warning">
      <AlertTitle>{t.expiredTitle}</AlertTitle>
      <AlertDescription>{t.expiredBody}</AlertDescription>
      {restartUrl ? (
        <AlertActions>
          <Button asChild intent="secondary" size="sm">
            {/* A route handler, not a page: a plain link. */}
            <a href={restartUrl}>{t.restart}</a>
          </Button>
        </AlertActions>
      ) : null}
    </Alert>
  );
}

type ConsentFormProps = {
  email: string;
  oidcQuery: string;
  restartUrl?: string | undefined;
  t: ConsentStrings;
};

const INITIAL: ConsentState = { status: "deciding", attempt: 0 };

/**
 * Allow or Deny, answered by the server action: Better Auth checks the signed request again,
 * records the consent and says where the app gets its answer, and the browser goes there.
 */
export function ConsentForm({ email, oidcQuery, restartUrl, t }: ConsentFormProps) {
  const [state, action, pending] = useActionState(consentAction, INITIAL);

  if (state.status === "leaving") return <LeavingFor url={state.url} />;

  return (
    <div className="consent-form">
      <AuthForm key={state.attempt} action={action}>
        <input type="hidden" name="oidcQuery" value={oidcQuery} />
        {state.problem ? (
          <Problem problem={state.problem} t={t} {...(restartUrl ? { restartUrl } : {})} />
        ) : null}
        <div className="consent-form__buttons">
          <SubmitButton
            pending={pending}
            pendingLabel={t.sending}
            name="decision"
            value="deny"
            intent="secondary"
          >
            {t.deny}
          </SubmitButton>
          <SubmitButton pending={pending} pendingLabel={t.sending} name="decision" value="allow">
            {t.allow}
          </SubmitButton>
        </div>
      </AuthForm>
      {/* A form of its own: it signs out, then the app's request starts again through sign-in. */}
      <Form action={switchAccountAction} className="consent-form__account">
        <input type="hidden" name="oidcQuery" value={oidcQuery} />
        {rich(t.signedInAs, {
          email: <strong>{email}</strong>,
          switch: <TextSubmit>{t.useAnotherAccount}</TextSubmit>,
        })}
      </Form>
    </div>
  );
}
