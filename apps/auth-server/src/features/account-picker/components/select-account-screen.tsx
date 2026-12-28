import {
  Alert,
  AlertActions,
  AlertDescription,
  Button,
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@nuvui/react";
import { format } from "@/shared/i18n/format";
import { getI18n } from "@/shared/i18n/server";
import { AuthCard } from "@/shared/ui/auth-card/auth-card";
import { UserAvatar } from "@/shared/ui/user-avatar/user-avatar";
import type { SelectAccountPageContext } from "../types";
import { SelectAccountForm } from "./select-account-form/select-account-form";

export async function SelectAccountScreen(context: SelectAccountPageContext) {
  const { t } = await getI18n();
  const text = t.selectAccount;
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
    case "ready": {
      const { account } = context;
      const name = account.name.trim() || account.email;
      return (
        <AuthCard
          title={text.title}
          description={format(text.description, { client: context.clientName })}
        >
          <Item variant="outline">
            <ItemMedia>
              <UserAvatar user={account} />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>{name}</ItemTitle>
              <ItemDescription>{account.email}</ItemDescription>
            </ItemContent>
          </Item>
          <SelectAccountForm
            continueLabel={format(text.continueAs, { name })}
            oidcQuery={context.oidcQuery}
            t={text}
          />
        </AuthCard>
      );
    }
  }
}
