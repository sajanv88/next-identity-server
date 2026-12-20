import type { ReactNode } from "react";
import { authPageHref } from "@/shared/auth/auth-pages";
import { rich } from "@/shared/i18n/rich";
import { getI18n } from "@/shared/i18n/server";
import { AuthCard } from "@/shared/ui/auth-card/auth-card";
import { TextLink } from "@/shared/ui/text-link/text-link";
import type { SignUpContext } from "../types";
import { SignUpForm } from "./sign-up-form/sign-up-form";

/** The OIDC query, if any, rides along to the login link. */
export async function SignUpScreen({
  oidcQuery,
  next,
  email,
  social,
}: SignUpContext & {
  /** The sign-in-with-a-provider buttons, from their feature: the page puts them here. */
  social?: ReactNode;
}) {
  const { t } = await getI18n();
  return (
    <AuthCard
      title={t.signUp.title}
      description={t.signUp.description}
      legalAction="signUp"
      footer={
        <p>
          {rich(t.signUp.haveAccount, {
            link: <TextLink href={authPageHref("login", oidcQuery)}>{t.signUp.signIn}</TextLink>,
          })}
        </p>
      }
    >
      {social}
      <SignUpForm
        next={next}
        email={email}
        retryHref={authPageHref("signup", oidcQuery)}
        t={t.signUp}
      />
    </AuthCard>
  );
}
