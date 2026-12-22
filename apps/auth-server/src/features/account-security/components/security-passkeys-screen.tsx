import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@nuvui/react";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { authPageHref } from "@/shared/auth/auth-pages";
import { getI18n } from "@/shared/i18n/server";
import { signInMethodsForAccount } from "../server/sign-in-methods";
import type { AccountUser } from "../types";
import { SecurityLayout } from "./security-layout/security-layout";

/** /account/security/passkeys: the passkeys card, once the account has a password. */
export async function SecurityPasskeysScreen({
  user,
  passkeys,
}: {
  user: AccountUser;
  /** The passkeys card, from its feature: the page puts it here. */
  passkeys: ReactNode;
}) {
  const [methods, { t }] = await Promise.all([signInMethodsForAccount("passkeys"), getI18n()]);
  if (!methods.passkeysOffered) notFound();
  return (
    <SecurityLayout user={user} active="passkeys">
      {methods.hasPassword ? (
        passkeys
      ) : (
        <Card>
          <CardHeader>
            <CardTitle asChild>
              <h2>{t.passkeySettings.title}</h2>
            </CardTitle>
            <CardDescription>{t.profile.passkeysNeedPassword}</CardDescription>
          </CardHeader>
          <CardContent>
            <Button asChild intent="secondary">
              <a href={authPageHref("forgotPassword")}>{t.profile.setPassword}</a>
            </Button>
          </CardContent>
        </Card>
      )}
    </SecurityLayout>
  );
}
