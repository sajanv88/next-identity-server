"use client";

import { Alert, AlertDescription, AlertTitle, Button, Separator } from "@nuvui/react";
import { useActionState } from "react";
import type { Dictionary } from "@/shared/i18n/dictionaries";
import { format } from "@/shared/i18n/format";
import { AuthForm } from "@/shared/ui/auth-form/auth-form";
import { LeavingFor } from "@/shared/ui/leaving-for/leaving-for";
import { socialSignInAction } from "../../actions/social-sign-in";
import type { SocialSignInContext, SocialSignInState } from "../../types";
import { ProviderMark } from "./provider-mark";
import "./social-sign-in.scss";

const INITIAL: SocialSignInState = { status: "idle", attempt: 0 };

/**
 * A button for each configured provider, above the email form, and what went wrong the last
 * time, if Better Auth sent the browser back with an error. One form: the pressed button's
 * name and value say which provider. Works without JavaScript too (a link to the provider).
 */
export function SocialSignInForm({
  providers,
  oidcQuery,
  returnTo,
  problem,
  t,
}: SocialSignInContext & { t: Dictionary["socialSignIn"] }) {
  const [state, action, pending] = useActionState(socialSignInAction, INITIAL);

  if (state.status === "leaving") {
    return (
      <div className="social-sign-in">
        <LeavingFor
          url={state.url}
          title={format(t.takingYouTo, { provider: state.providerName })}
        />
      </div>
    );
  }

  return (
    <div className="social-sign-in">
      {problem && state.status === "idle" ? (
        <Alert intent="warning">
          {t.problems[problem].title ? <AlertTitle>{t.problems[problem].title}</AlertTitle> : null}
          <AlertDescription>{t.problems[problem].text}</AlertDescription>
        </Alert>
      ) : null}
      {state.status === "failed" ? (
        <Alert intent="danger">
          <AlertDescription>{state.message}</AlertDescription>
        </Alert>
      ) : null}
      {providers.length > 0 ? (
        <>
          <AuthForm action={action}>
            <input type="hidden" name="oidcQuery" value={oidcQuery} />
            <input type="hidden" name="returnTo" value={returnTo} />
            <div className="social-sign-in__buttons">
              {providers.map((provider) => (
                <Button
                  key={provider.id}
                  type="submit"
                  name="provider"
                  value={provider.id}
                  intent="secondary"
                  disabled={pending}
                  className="social-sign-in__button"
                >
                  <ProviderMark id={provider.id} />
                  {format(t.continueWith, { provider: provider.name })}
                </Button>
              ))}
            </div>
          </AuthForm>
          <div className="social-sign-in__or">
            <Separator decorative />
            <span>{t.orEmail}</span>
            <Separator decorative />
          </div>
        </>
      ) : null}
    </div>
  );
}
