import { Alert, AlertDescription, AlertTitle } from "@nuvui/react";
import { rich } from "@/shared/i18n/rich";
import { getI18n } from "@/shared/i18n/server";
import { AuthCard } from "@/shared/ui/auth-card/auth-card";
import { TextLink } from "@/shared/ui/text-link/text-link";
import type { MagicLinkContext } from "../types";
import { MagicLinkForm } from "./magic-link-form/magic-link-form";
import "./magic-link-screen.scss";

/** /magic-link: ask for a link, after explaining one that didn't work if that's how we got here. */
export async function MagicLinkScreen(context: MagicLinkContext) {
  const { t } = await getI18n();
  return (
    <AuthCard
      title={t.magicLink.title}
      description={t.magicLink.description}
      footer={
        <p>
          {rich(t.magicLink.usePassword, {
            link: <TextLink href={context.loginHref}>{t.magicLink.signIn}</TextLink>,
          })}
        </p>
      }
    >
      <div className="magic-link-screen">
        {context.linkFailed ? (
          <Alert intent="warning">
            <AlertTitle>{t.magicLink.failedTitle}</AlertTitle>
            <AlertDescription>{t.magicLink.failedBody}</AlertDescription>
          </Alert>
        ) : null}
        <MagicLinkForm
          callbackURL={context.callbackURL}
          errorCallbackURL={context.errorCallbackURL}
          retryHref={context.retryHref}
          t={t.magicLink}
        />
      </div>
    </AuthCard>
  );
}
