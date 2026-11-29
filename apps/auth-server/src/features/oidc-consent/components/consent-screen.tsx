import { Alert, AlertActions, AlertDescription, Button } from "@nuvui/react";
import { env } from "@/shared/config/env";
import { AuthCard } from "@/shared/ui/auth-card/auth-card";
import type { ConsentPageContext } from "../types";
import { ConsentForm } from "./consent-form/consent-form";
import { ReturnNotice } from "./return-notice/return-notice";
import { ScopeList } from "./scope-list/scope-list";

export function ConsentScreen(context: ConsentPageContext) {
  const { appName } = env();
  switch (context.status) {
    case "invalid":
      return (
        <AuthCard title="Nothing to approve">
          <Alert intent="warning">
            <AlertDescription>
              This link isn't a request from an app, or the app no longer exists. Go back to the app
              and sign in from there.
            </AlertDescription>
          </Alert>
        </AuthCard>
      );
    case "expired":
      return (
        <AuthCard title="This request has expired">
          <Alert intent="warning">
            <AlertDescription>
              It's good for 10 minutes. Start again to get a fresh one from the app.
            </AlertDescription>
            {context.restartUrl ? (
              <AlertActions>
                <Button asChild intent="secondary" size="sm">
                  {/* A route handler, not a page: a plain link. */}
                  <a href={context.restartUrl}>Start again</a>
                </Button>
              </AlertActions>
            ) : null}
          </Alert>
        </AuthCard>
      );
    case "ready":
      return (
        <AuthCard
          title={`Allow ${context.clientName} to use your account?`}
          description={`${context.clientName} is asking for this from your ${appName} account:`}
        >
          <ScopeList scopes={context.scopes} />
          <ReturnNotice returnTo={context.returnTo} selfRegistered={context.selfRegistered} />
          <ConsentForm
            email={context.email}
            oidcQuery={context.oidcQuery}
            restartUrl={context.restartUrl}
          />
        </AuthCard>
      );
  }
}
