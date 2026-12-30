import { SendIcon } from "@nuvui/icons";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Empty,
  EmptyDescription,
  EmptyMedia,
  EmptyTitle,
} from "@nuvui/react";
import { db } from "@repo/db";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import type { ReactNode } from "react";
import { requireAdmin } from "@/shared/auth/session";
import { env } from "@/shared/config/env";
import { ListPagination } from "@/shared/ui/list-pagination/list-pagination";
import { WEBHOOKS_PATH, webhookHref, webhookPath } from "../../paths";
import { eventPreviews } from "../../server/previews";
import { webhookPageData } from "../../server/webhooks";
import { DeliveriesTable } from "../deliveries-table/deliveries-table";
import { WebhookActions } from "../webhook-actions/webhook-actions";
import { WebhookStatus, when } from "../webhooks-table/webhooks-table";
import "./webhook-screen.scss";

/** /admin/webhooks/[id]: the webhook, its buttons, and its deliveries 50 a page. */
export async function WebhookScreen({ id, page }: { id: string; page: number }) {
  await requireAdmin(webhookPath(id));
  const data = await webhookPageData(db, id, page);
  if (!data) notFound();
  if (data.page !== page) redirect(webhookHref(id, data.page));
  const { webhook, deliveries, sending, organizations } = data;
  const names = new Map(organizations.map((organization) => [organization.id, organization.name]));

  const facts: { label: string; value: ReactNode }[] = [
    { label: "Service", value: `${webhook.service} (${webhook.clientId})` },
    {
      label: "Events",
      value: (
        <ul className="webhook-screen__list">
          {webhook.events.map((event) => (
            <li key={event} className="webhook-screen__code">
              {event}
            </li>
          ))}
        </ul>
      ),
    },
    {
      label: "Accounts",
      value:
        webhook.organizationIds.length === 0
          ? "Every account"
          : `Only those managed by ${webhook.organizationIds
              .map((orgId) => names.get(orgId) ?? "an organization that no longer exists")
              .join(", ")}`,
    },
    {
      label: "Personal data",
      value: webhook.includePersonalData
        ? "Email, its verification and name on account events"
        : "Ids only",
    },
    {
      label: "Last delivered",
      value: webhook.lastDeliveredAt
        ? `${when.format(new Date(webhook.lastDeliveredAt))} UTC`
        : "Never",
    },
  ];

  return (
    <div className="webhook-screen">
      <Breadcrumb>
        <BreadcrumbList>
          <BreadcrumbItem>
            <BreadcrumbLink asChild>
              <Link href="/admin">Admin</Link>
            </BreadcrumbLink>
          </BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem>
            <BreadcrumbLink asChild>
              <Link href={WEBHOOKS_PATH}>Webhooks</Link>
            </BreadcrumbLink>
          </BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem>
            <BreadcrumbPage>{webhook.service}</BreadcrumbPage>
          </BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>

      {sending ? null : (
        <Alert intent="warning" role="note">
          <AlertTitle>Webhooks are off</AlertTitle>
          <AlertDescription>
            Nothing is sent to any webhook until they're turned on on{" "}
            <Link href={WEBHOOKS_PATH}>Webhooks</Link>. A test event is still sent.
          </AlertDescription>
        </Alert>
      )}

      <Card>
        <CardContent className="webhook-screen__header">
          <div className="webhook-screen__heading">
            <h1 className="webhook-screen__title">{webhook.url}</h1>
            <WebhookStatus webhook={webhook} />
            {webhook.includePersonalData ? <Badge variant="outline">Personal data</Badge> : null}
          </div>
          <dl className="webhook-screen__facts">
            {facts.map((fact) => (
              <div key={fact.label} className="webhook-screen__fact">
                <dt className="webhook-screen__label">{fact.label}</dt>
                <dd className="webhook-screen__value">{fact.value}</dd>
              </div>
            ))}
          </dl>
          <WebhookActions
            webhook={webhook}
            organizations={organizations}
            previews={eventPreviews(env().betterAuthUrl)}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle asChild>
            <h2>Deliveries</h2>
          </CardTitle>
          <CardDescription>
            The last 30 days, newest first. Resend sends one again from its first attempt.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {deliveries.length === 0 ? (
            <Empty>
              <EmptyMedia>
                <SendIcon />
              </EmptyMedia>
              <EmptyTitle asChild>
                <h3>Nothing sent yet</h3>
              </EmptyTitle>
              <EmptyDescription>
                Deliveries show up here once one of its events happens.
              </EmptyDescription>
            </Empty>
          ) : (
            <>
              <DeliveriesTable webhookId={webhook.id} deliveries={deliveries} />
              {data.pageCount > 1 ? (
                <ListPagination
                  page={data.page}
                  pageCount={data.pageCount}
                  total={data.total}
                  perPage={data.perPage}
                  things="deliveries"
                  hrefFor={(next) => webhookHref(id, next)}
                />
              ) : null}
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
