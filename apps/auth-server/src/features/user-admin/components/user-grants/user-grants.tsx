import { PlugIcon } from "@nuvui/icons";
import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Empty,
  EmptyDescription,
  EmptyMedia,
  EmptyTitle,
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@nuvui/react";
import { Suspense } from "react";
import { RowsSkeleton } from "@/shared/ui/list-skeleton/list-skeleton";
import { SectionBoundary } from "@/shared/ui/section-boundary/section-boundary";
import { TextLink } from "@/shared/ui/text-link/text-link";
import { removeGrantAction } from "../../actions/users";
import { userPath } from "../../paths";
import { userGrantsForAdmin } from "../../server/pages";
import type { GrantRow } from "../../types";
import { ConfirmAction } from "../confirm-action/confirm-action";
import { dayFormat } from "../user-badges";
import "./user-grants.scss";

function usedText(grant: GrantRow): string {
  const granted = `Granted ${dayFormat.format(new Date(grant.grantedAt))}`;
  return grant.lastUsedAt
    ? `${granted}, last used ${dayFormat.format(new Date(grant.lastUsedAt))}`
    : granted;
}

/**
 * Apps' access to accounts, with Remove access on each. `show` is what each row names: the app
 * (on a person's page) or the person (on an app's page).
 */
export function GrantList({
  grants,
  show,
  labelledBy,
}: {
  grants: GrantRow[];
  show: "app" | "person";
  labelledBy: string;
}) {
  return (
    <ItemGroup variant="outline" aria-labelledby={labelledBy}>
      {grants.map((grant) => (
        <Item key={`${grant.userId}:${grant.clientId}`}>
          <ItemContent>
            <ItemTitle>
              {show === "app" ? (
                grant.app
              ) : (
                <TextLink href={userPath(grant.userId)}>{grant.name}</TextLink>
              )}
              {grant.offline ? (
                <Badge
                  variant="outline"
                  className="user-grants__badge"
                  title="It can get tokens without them signing in again"
                >
                  Offline access
                </Badge>
              ) : null}
            </ItemTitle>
            <ItemDescription>
              {show === "person" && grant.name !== grant.email ? `${grant.email}. ` : ""}
              {usedText(grant)}
            </ItemDescription>
            {grant.apis.length > 0 || grant.scopes.length > 0 ? (
              <ul className="user-grants__access">
                {grant.apis.map((api) => (
                  <li key={api} className="user-grants__api" title={api}>
                    {api}
                  </li>
                ))}
                {grant.scopes.length > 0 ? (
                  <li className="user-grants__scopes">{grant.scopes.join(" ")}</li>
                ) : null}
              </ul>
            ) : null}
          </ItemContent>
          <ItemActions>
            <ConfirmAction
              action={removeGrantAction.bind(null, grant.userId, grant.clientId)}
              label="Remove access"
              title={`Remove ${grant.app}'s access to ${grant.name}'s account?`}
              description="It must ask them again before it signs them in or gets a token for them, and the tokens it holds that this server stores stop working now. Tokens it already has for an API last until they expire, at most the access token lifetime. They get an email."
              confirm="Remove access"
              working="Removing…"
              done={`${grant.app} no longer has access to ${grant.name}'s account`}
            />
          </ItemActions>
        </Item>
      ))}
    </ItemGroup>
  );
}

const HEADING_ID = "user-grants-heading";

async function GrantRows({ userId }: { userId: string }) {
  const grants = await userGrantsForAdmin(userId);
  if (grants.length === 0) {
    return (
      <Empty>
        <EmptyMedia>
          <PlugIcon />
        </EmptyMedia>
        <EmptyTitle asChild>
          <h3>No app has access</h3>
        </EmptyTitle>
        <EmptyDescription>
          Apps they allow to use their account show up here, with what they may do.
        </EmptyDescription>
      </Empty>
    );
  }
  return <GrantList grants={grants} show="app" labelledBy={HEADING_ID} />;
}

/** The apps that hold access to the person's account. */
export function UserGrants({ userId }: { userId: string }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle asChild>
          <h2 id={HEADING_ID}>Apps with access</h2>
        </CardTitle>
        <CardDescription>
          Apps they allowed to use their account, or that can still get tokens for it.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <SectionBoundary what="the apps">
          <Suspense fallback={<RowsSkeleton count={2} label="Loading the apps" />}>
            <GrantRows userId={userId} />
          </Suspense>
        </SectionBoundary>
      </CardContent>
    </Card>
  );
}
