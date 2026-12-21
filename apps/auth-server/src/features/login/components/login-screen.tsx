import type { ReactNode } from "react";
import { env } from "@/shared/config/env";
import { format } from "@/shared/i18n/format";
import { rich } from "@/shared/i18n/rich";
import { getI18n } from "@/shared/i18n/server";
import { AuthCard } from "@/shared/ui/auth-card/auth-card";
import { TextLink } from "@/shared/ui/text-link/text-link";
import type { LoginContext } from "../types";
import { LoginForm } from "./login-form/login-form";

/** Its links keep the OIDC query (or returnTo) the page was opened with. */
export async function LoginScreen({
  social,
  passkey,
  organization,
  ...context
}: LoginContext & {
  /** The sign-in-with-a-provider buttons, from their feature: the page puts them here. */
  social?: ReactNode;
  /** Sign in with a passkey, under the form, when passkeys are on. */
  passkey?: ReactNode;
  organization?: { name: string; signIn: ReactNode } | undefined;
}) {
  const { appName } = env();
  const { t } = await getI18n();
  return (
    <AuthCard
      title={t.login.title}
      description={
        organization
          ? format(t.login.organizationDescription, { appName, organization: organization.name })
          : format(t.login.description, { appName })
      }
      legalAction="signIn"
      footer={
        <>
          <p>
            <TextLink href={context.magicLinkHref}>{t.login.magicLink}</TextLink>
          </p>
          {context.ssoHref ? (
            <p>
              <TextLink href={context.ssoHref}>{t.login.singleSignOn}</TextLink>
            </p>
          ) : null}
          <p>
            {rich(t.login.newHere, {
              link: <TextLink href={context.signUpHref}>{t.login.createAccount}</TextLink>,
            })}
          </p>
        </>
      }
    >
      {organization?.signIn}
      {social}
      <LoginForm
        oidcQuery={context.oidcQuery}
        returnTo={context.returnTo}
        restartUrl={context.restartUrl}
        forgotPasswordHref={context.forgotPasswordHref}
        passkeyAutofill={Boolean(passkey)}
        t={t.login}
      />
      {passkey}
    </AuthCard>
  );
}
