import { Alert, AlertActions, AlertDescription, Button } from "@nuvui/react";
import { env } from "@/shared/config/env";
import { format } from "@/shared/i18n/format";
import { getI18n } from "@/shared/i18n/server";
import { AuthCard } from "@/shared/ui/auth-card/auth-card";
import type { ConsentPageContext } from "../types";
import { ConsentForm } from "./consent-form/consent-form";
import { ReturnNotice } from "./return-notice/return-notice";
import { ScopeList } from "./scope-list/scope-list";

export async function ConsentScreen(context: ConsentPageContext) {
  const { appName } = env();
  const { t } = await getI18n();
  const text = t.consent;
  switch (context.status) {
    case "invalid":
      return (
        <AuthCard title={text.invalidTitle}>
          <Alert intent="warning">
            <AlertDescription>{text.invalidBody}</AlertDescription>
          </Alert>
        </AuthCard>
      );
    case "expired":
      return (
        <AuthCard title={text.expiredTitle}>
          <Alert intent="warning">
            <AlertDescription>{text.expiredBody}</AlertDescription>
            {context.restartUrl ? (
              <AlertActions>
                <Button asChild intent="secondary" size="sm">
                  {/* A route handler, not a page: a plain link. */}
                  <a href={context.restartUrl}>{text.restart}</a>
                </Button>
              </AlertActions>
            ) : null}
          </Alert>
        </AuthCard>
      );
    case "ready":
      return (
        <AuthCard
          title={format(text.title, { client: context.clientName })}
          description={format(text.description, { client: context.clientName, appName })}
        >
          <ScopeList scopes={context.scopes} />
          <ReturnNotice
            returnTo={context.returnTo}
            selfRegistered={context.selfRegistered}
            t={text.returnNotice}
          />
          <ConsentForm
            email={context.email}
            oidcQuery={context.oidcQuery}
            restartUrl={context.restartUrl}
            t={text}
          />
        </AuthCard>
      );
  }
}
