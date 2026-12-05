import { Alert, AlertDescription, AlertTitle } from "@nuvui/react";
import { AuthCard } from "@/shared/ui/auth-card/auth-card";
import { TextLink } from "@/shared/ui/text-link/text-link";
import type { SsoSignInContext } from "../types";
import { SsoSignInForm } from "./sso-sign-in-form/sso-sign-in-form";
import "./sso-sign-in-screen.scss";

/** /login/sso: sign in through the company's identity provider, found by the email's domain. */
export function SsoSignInScreen({ problem, loginHref, ...context }: SsoSignInContext) {
  return (
    <AuthCard
      title="Sign in with single sign-on"
      description="If your company signs you in, use your work email."
      footer={
        <p>
          Rather use your password? <TextLink href={loginHref}>Sign in</TextLink>
        </p>
      }
    >
      <div className="sso-sign-in-screen">
        {problem ? (
          <Alert intent="warning">
            {problem.title ? <AlertTitle>{problem.title}</AlertTitle> : null}
            <AlertDescription>{problem.text}</AlertDescription>
          </Alert>
        ) : null}
        <SsoSignInForm {...context} />
      </div>
    </AuthCard>
  );
}
