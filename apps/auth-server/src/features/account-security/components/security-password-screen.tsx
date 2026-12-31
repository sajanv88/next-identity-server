import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@nuvui/react";
import { authPageHref } from "@/shared/auth/auth-pages";
import { format } from "@/shared/i18n/format";
import { getI18n, languageChoices } from "@/shared/i18n/server";
import { accountDeletionFor } from "../server/delete-account";
import { signInMethodsForAccount } from "../server/sign-in-methods";
import type { AccountUser } from "../types";
import { ChangePasswordForm } from "./change-password-form/change-password-form";
import { DeleteAccountCard } from "./delete-account/delete-account-card";
import { LanguageForm } from "./language-form/language-form";
import { SecurityLayout } from "./security-layout/security-layout";
import "./security-password-screen.scss";

/**
 * /account/security: the password, the providers linked to the account, the language, and
 * deleting the account.
 */
export async function SecurityPasswordScreen({ user }: { user: AccountUser }) {
  const [methods, { locale, t }, languages] = await Promise.all([
    signInMethodsForAccount("password"),
    getI18n(),
    languageChoices(),
  ]);
  const text = t.profile;
  const deletion = await accountDeletionFor(user, methods.hasPassword);
  const others = new Intl.ListFormat(locale, { type: "conjunction" }).format(methods.providers);
  return (
    <SecurityLayout user={user} active="password">
      <Card>
        <CardHeader>
          <CardTitle asChild>
            <h2>{text.passwordTitle}</h2>
          </CardTitle>
          <CardDescription>
            {methods.hasPassword
              ? text.passwordDescription
              : format(text.noPasswordDescription, { providers: others })}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {methods.hasPassword ? (
            <ChangePasswordForm t={text} />
          ) : (
            // A reset link creates the password: it proves the email is theirs first.
            <Button asChild intent="secondary">
              <a href={authPageHref("forgotPassword")}>{text.setPassword}</a>
            </Button>
          )}
        </CardContent>
      </Card>

      {methods.providers.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle asChild>
              <h2>{text.linkedTitle}</h2>
            </CardTitle>
            <CardDescription>{text.linkedDescription}</CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="security-password-screen__providers">
              {methods.providers.map((name) => (
                <li key={name}>
                  <Badge variant="outline">{name}</Badge>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : null}

      {languages.length > 1 ? (
        <Card>
          <CardHeader>
            <CardTitle asChild>
              <h2>{text.languageTitle}</h2>
            </CardTitle>
            <CardDescription>{text.languageDescription}</CardDescription>
          </CardHeader>
          <CardContent>
            <LanguageForm current={locale} choices={languages} t={text} />
          </CardContent>
        </Card>
      ) : null}

      {deletion ? <DeleteAccountCard deletion={deletion} email={user.email} t={text} /> : null}
    </SecurityLayout>
  );
}
