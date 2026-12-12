import { Tabs, TabsContent, TabsList, TabsTrigger } from "@nuvui/react";
import { rich } from "@/shared/i18n/rich";
import { getI18n } from "@/shared/i18n/server";
import { AuthCard } from "@/shared/ui/auth-card/auth-card";
import { TextLink } from "@/shared/ui/text-link/text-link";
import type { TwoFactorPageContext } from "../types";
import { VerifyForm } from "./verify-form/verify-form";

/** /two-factor: the second step of a password sign-in, by app code or backup code. */
export async function TwoFactorScreen({ oidcQuery, returnTo, loginHref }: TwoFactorPageContext) {
  const { t } = await getI18n();
  const text = t.twoFactor;
  return (
    <AuthCard
      title={text.title}
      description={text.description}
      footer={
        <p>
          {rich(text.notYou, { link: <TextLink href={loginHref}>{text.signInAgain}</TextLink> })}
        </p>
      }
    >
      <Tabs defaultValue="totp">
        <TabsList aria-label={text.methods}>
          <TabsTrigger value="totp">{text.app}</TabsTrigger>
          <TabsTrigger value="backup">{text.backup}</TabsTrigger>
        </TabsList>
        <TabsContent value="totp">
          <VerifyForm
            method="totp"
            oidcQuery={oidcQuery}
            returnTo={returnTo}
            loginHref={loginHref}
            t={text}
          />
        </TabsContent>
        <TabsContent value="backup">
          <VerifyForm
            method="backup"
            oidcQuery={oidcQuery}
            returnTo={returnTo}
            loginHref={loginHref}
            t={text}
          />
        </TabsContent>
      </Tabs>
    </AuthCard>
  );
}
