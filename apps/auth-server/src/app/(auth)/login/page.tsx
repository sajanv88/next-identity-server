import type { Metadata } from "next";
import { LoginScreen, loginPageContext } from "@/features/login";
import { PasskeySignIn } from "@/features/passkey-sign-in";
import { SocialSignIn, socialSignInPageContext } from "@/features/social-sign-in";
import {
  companySignInChoice,
  companySignInRedirect,
  OrganizationSignIn,
  organizationSignInContext,
} from "@/features/sso-sign-in";
import { env } from "@/shared/config/env";
import { getI18n } from "@/shared/i18n/server";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.login.pageTitle };
}

// Reads the session to send signed-in visitors on: blocks on it, by design.
export const instant = false;

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const { query: shown, social } = socialSignInPageContext(await searchParams);
  const { query, passwordChosen } = companySignInChoice(shown);
  const context = await loginPageContext(query);
  // An app that names someone at a company with a provider: straight to the company's sign-in,
  // unless a sign-in that went wrong has something to say first, or they chose their password.
  if (!social?.problem) await companySignInRedirect(context.oidcQuery, { passwordChosen });
  const organization = await organizationSignInContext(context.oidcQuery);
  const { t } = await getI18n();
  return (
    <LoginScreen
      {...context}
      social={social ? <SocialSignIn {...social} /> : null}
      passkey={
        env().passkeys ? (
          <PasskeySignIn
            oidcQuery={context.oidcQuery}
            returnTo={context.returnTo}
            restartUrl={context.restartUrl}
            t={{
              passkey: t.login.passkey,
              passkeyWaiting: t.login.passkeyWaiting,
              failed: t.errors.passkeyFailed,
            }}
          />
        ) : null
      }
      organization={
        organization && {
          name: organization.name,
          signIn: <OrganizationSignIn {...organization} />,
        }
      }
    />
  );
}
