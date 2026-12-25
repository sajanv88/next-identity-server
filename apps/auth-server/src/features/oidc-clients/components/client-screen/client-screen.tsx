import { UsersIcon } from "@nuvui/icons";
import {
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
import Link from "next/link";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { RecentActivity } from "@/features/activity-admin";
import { GrantList } from "@/features/user-admin";
import { ListPagination } from "@/shared/ui/list-pagination/list-pagination";
import { CLIENTS_LIST_PATH, clientHref, clientPath } from "../../paths";
import { clientPageForAdmin } from "../../server/client-page";
import type { ClientRow } from "../../types";
import { KINDS } from "../clients-table/clients-table";
import { CopyClientId } from "../copy-client-id/copy-client-id";
import "./client-screen.scss";

const created = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeZone: "UTC" });

const ORIGINS: Partial<Record<ClientRow["origin"], string>> = {
  "metadata-document": "Discovered",
  registration: "Registered",
};

function Addresses({ items }: { items: string[] }) {
  if (items.length === 0) return <span className="client-screen__none">None</span>;
  return (
    <ul className="client-screen__list">
      {items.map((item) => (
        <li key={item} className="client-screen__code">
          {item}
        </li>
      ))}
    </ul>
  );
}

function ClientHeader({ client }: { client: ClientRow }) {
  const facts: { label: string; value: ReactNode }[] = [
    { label: "Client ID", value: <CopyClientId clientId={client.clientId} name={client.name} /> },
    { label: "Created", value: created.format(new Date(client.createdAt)) },
    { label: "Redirect URIs", value: <Addresses items={client.redirectUris} /> },
    { label: "APIs", value: <Addresses items={client.apis} /> },
    {
      label: "API scopes",
      value:
        client.scopes.length > 0 ? (
          client.scopes.join(" ")
        ) : (
          <span className="client-screen__none">None</span>
        ),
    },
  ];
  const origin = ORIGINS[client.origin];
  return (
    <Card>
      <CardContent className="client-screen__header">
        <div className="client-screen__heading">
          <h1 className="client-screen__title">{client.name}</h1>
          <Badge
            intent={KINDS[client.kind].intent}
            {...(client.kind === "service" ? { variant: "outline" as const } : {})}
          >
            {KINDS[client.kind].label}
          </Badge>
          {origin ? <Badge variant="outline">{origin}</Badge> : null}
          {client.provisioned ? <Badge variant="outline">Provisioned</Badge> : null}
          {client.disabled ? (
            <Badge intent="warning" variant="outline">
              Disabled
            </Badge>
          ) : null}
        </div>
        <dl className="client-screen__facts">
          {facts.map((fact) => (
            <div key={fact.label} className="client-screen__fact">
              <dt className="client-screen__label">{fact.label}</dt>
              <dd className="client-screen__value">{fact.value}</dd>
            </div>
          ))}
        </dl>
      </CardContent>
    </Card>
  );
}

const HEADING_ID = "client-grants-heading";

/**
 * /admin/clients/[id]: what the list shows of a client, and the people with access to it, ten
 * a page. Checks the admin session itself.
 */
export async function ClientScreen({ id, page }: { id: string; page: number }) {
  const { client, grants, ...pages } = await clientPageForAdmin(id, page);
  // Past the end: access removed from the last person on the last page, or an old link.
  if (pages.page !== page) redirect(clientHref(id, pages.page));
  return (
    <div className="client-screen">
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
              <Link href={CLIENTS_LIST_PATH}>OIDC clients</Link>
            </BreadcrumbLink>
          </BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem>
            <BreadcrumbPage>{client.name}</BreadcrumbPage>
          </BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>
      <ClientHeader client={client} />
      {client.kind === "service" ? null : (
        <Card>
          <CardHeader>
            <CardTitle asChild>
              <h2 id={HEADING_ID}>People with access</h2>
            </CardTitle>
            <CardDescription>
              {pages.total === 1
                ? "One person allowed it to use their account, or it can still get tokens for them."
                : `${pages.total} people allowed it to use their account, or it can still get tokens for them. The most recently active first.`}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {grants.length === 0 ? (
              <Empty>
                <EmptyMedia>
                  <UsersIcon />
                </EmptyMedia>
                <EmptyTitle asChild>
                  <h3>Nobody yet</h3>
                </EmptyTitle>
                <EmptyDescription>
                  People show up here once they sign in through it and allow it access.
                </EmptyDescription>
              </Empty>
            ) : (
              <>
                <GrantList grants={grants} show="person" labelledBy={HEADING_ID} />
                {pages.pageCount > 1 ? (
                  <ListPagination {...pages} things="people" hrefFor={(n) => clientHref(id, n)} />
                ) : null}
              </>
            )}
          </CardContent>
        </Card>
      )}
      <RecentActivity of={{ clientId: client.clientId }} returnTo={clientPath(id)} />
    </div>
  );
}
