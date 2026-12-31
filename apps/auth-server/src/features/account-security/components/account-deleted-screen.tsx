import { Button } from "@nuvui/react";
import { authPageHref } from "@/shared/auth/auth-pages";
import { env } from "@/shared/config/env";
import { format } from "@/shared/i18n/format";
import { getI18n } from "@/shared/i18n/server";
import { AuthCard } from "@/shared/ui/auth-card/auth-card";
import { TextLink } from "@/shared/ui/text-link/text-link";

/** Where deleting your own account lands: no session any more, so an auth page. */
export async function AccountDeletedScreen() {
  const { t } = await getI18n();
  const text = t.accountDeleted;
  return (
    <AuthCard
      title={text.title}
      description={format(text.description, { appName: env().appName })}
      footer={
        <p>
          <TextLink href={authPageHref("login")}>{text.signIn}</TextLink>
        </p>
      }
    >
      <Button asChild intent="secondary">
        <a href={authPageHref("signup")}>{text.signUp}</a>
      </Button>
    </AuthCard>
  );
}
