import { Alert, AlertDescription, AlertTitle } from "@nuvui/react";
import { rich } from "@/shared/i18n/rich";
import { getI18n } from "@/shared/i18n/server";
import { AuthCard } from "@/shared/ui/auth-card/auth-card";
import { TextLink } from "@/shared/ui/text-link/text-link";
import type { SsoSignInContext } from "../types";
import { SsoSignInForm } from "./sso-sign-in-form/sso-sign-in-form";
import "./sso-sign-in-screen.scss";

/** /login/sso: sign in through the company's identity provider, found by the email's domain. */
export async function SsoSignInScreen({ problem, loginHref, ...context }: SsoSignInContext) {
  const { t } = await getI18n();
  const text = t.ssoSignIn;
  return (
    <AuthCard
      title={text.title}
      description={text.description}
      footer={
        loginHref ? (
          <p>
            {rich(text.usePassword, { link: <TextLink href={loginHref}>{text.signIn}</TextLink> })}
          </p>
        ) : null
      }
    >
      <div className="sso-sign-in-screen">
        {problem ? (
          <Alert intent="warning">
            {text.problems[problem].title ? (
              <AlertTitle>{text.problems[problem].title}</AlertTitle>
            ) : null}
            <AlertDescription>{text.problems[problem].text}</AlertDescription>
          </Alert>
        ) : null}
        <SsoSignInForm {...context} t={text} />
      </div>
    </AuthCard>
  );
}
