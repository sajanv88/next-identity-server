import { SendIcon } from "@nuvui/icons";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Empty,
  EmptyActions,
  EmptyDescription,
  EmptyMedia,
  EmptyTitle,
} from "@nuvui/react";
import { db } from "@repo/db";
import { requireAdmin } from "@/shared/auth/session";
import { env } from "@/shared/config/env";
import { TableSkeleton } from "@/shared/ui/list-skeleton/list-skeleton";
import { PageHeader } from "@/shared/ui/page-header/page-header";
import { TextLink } from "@/shared/ui/text-link/text-link";
import { WEBHOOK_SETTINGS_TTL_MS } from "@/shared/webhooks/settings";
import { WEBHOOKS_PATH } from "../paths";
import { eventPreviews } from "../server/previews";
import { webhooksScreenData } from "../server/webhooks";
import { AddWebhookDialog } from "./add-webhook-dialog/add-webhook-dialog";
import { WebhooksSwitch } from "./webhooks-switch/webhooks-switch";
import { WEBHOOK_COLUMNS, WebhooksTable } from "./webhooks-table/webhooks-table";

const TITLE = "Webhooks";
const DESCRIPTION = "Services told when accounts, sign-ins, apps and trusted origins change.";

export function WebhooksScreenSkeleton() {
  return (
    <>
      <PageHeader title={TITLE} description={DESCRIPTION} />
      <TableSkeleton columns={WEBHOOK_COLUMNS} rows={3} label="Loading the webhooks" />
    </>
  );
}

function NoServices() {
  return (
    <Alert intent="info" role="note">
      <AlertTitle>A webhook belongs to a service</AlertTitle>
      <AlertDescription>
        Add a service on <TextLink href="/admin/clients">OIDC clients</TextLink> first: its client
        ID is the audience of every event it gets.
      </AlertDescription>
    </Alert>
  );
}

/** /admin/webhooks: the switch for all of them, then the list. Checks the admin itself. */
export async function WebhooksScreen() {
  await requireAdmin(WEBHOOKS_PATH);
  const { enabled, webhooks, services, organizations } = await webhooksScreenData(db);
  const previews = eventPreviews(env().betterAuthUrl);
  return (
    <>
      <PageHeader
        title={TITLE}
        description={DESCRIPTION}
        action={<WebhooksSwitch enabled={enabled} />}
      />
      {enabled ? null : (
        <Alert intent="warning" role="note">
          <AlertTitle>Webhooks are off</AlertTitle>
          <AlertDescription>
            Nothing is sent, and no events are kept to send later. Deliveries already waiting for a
            retry wait too. Every server follows a change within {WEBHOOK_SETTINGS_TTL_MS / 1000}{" "}
            seconds.
          </AlertDescription>
        </Alert>
      )}
      {services.length === 0 ? <NoServices /> : null}
      {webhooks.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle asChild>
              <h2>Endpoints</h2>
            </CardTitle>
            <CardDescription>
              Each gets the events it asked for, retried 15 minutes, 1 hour and 8 hours after a
              failed attempt.
            </CardDescription>
            <CardAction>
              <AddWebhookDialog
                services={services}
                organizations={organizations}
                previews={previews}
              />
            </CardAction>
          </CardHeader>
          <CardContent>
            <WebhooksTable webhooks={webhooks} />
          </CardContent>
        </Card>
      ) : (
        <Empty>
          <EmptyMedia>
            <SendIcon />
          </EmptyMedia>
          <EmptyTitle asChild>
            <h2>No webhooks</h2>
          </EmptyTitle>
          <EmptyDescription>
            Add one to tell a service when someone signs up, is disabled, or an app changes.
          </EmptyDescription>
          <EmptyActions>
            <AddWebhookDialog
              services={services}
              organizations={organizations}
              previews={previews}
            />
          </EmptyActions>
        </Empty>
      )}
    </>
  );
}
