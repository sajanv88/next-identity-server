import { GlobeIcon } from "@nuvui/icons";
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
import { ADDED_ORIGINS_TTL_SECONDS, MAX_ADDED_ORIGINS } from "@/shared/auth/trusted-origins";
import { TableSkeleton } from "@/shared/ui/list-skeleton/list-skeleton";
import { PageHeader } from "@/shared/ui/page-header/page-header";
import { TextLink } from "@/shared/ui/text-link/text-link";
import { listTrustedOriginsForAdmin } from "../server/origins";
import { AddOriginDialog } from "./add-origin-dialog/add-origin-dialog";
import { ORIGIN_COLUMNS, OriginsTable } from "./origins-table/origins-table";

const TITLE = "Trusted origins";
const DESCRIPTION = "Sites, besides this server, that sign-in trusts.";

/** What a trusted origin allows, and what it doesn't: adding one is a security decision. */
function WhatItMeans() {
  return (
    <Alert intent="info" role="note">
      <AlertTitle>What trusting an origin allows</AlertTitle>
      <AlertDescription>
        A page there may post to sign-in with people's cookies, as an app sharing this server's
        session cookie does, and sign-in, email confirmation and password resets may send people
        back to it. An app that signs people in through OpenID Connect doesn't need to be here: its
        redirect URIs are set on <TextLink href="/admin/clients">OIDC clients</TextLink>. Changes
        apply on every server within {ADDED_ORIGINS_TTL_SECONDS} seconds.
      </AlertDescription>
    </Alert>
  );
}

/** The screen while it loads: the route's loading.tsx. */
export function TrustedOriginsScreenSkeleton() {
  return (
    <>
      <PageHeader title={TITLE} description={DESCRIPTION} />
      <TableSkeleton columns={ORIGIN_COLUMNS} rows={3} label="Loading the trusted origins" />
    </>
  );
}

/** Checks the admin session itself. */
export async function TrustedOriginsScreen() {
  const { rows, added } = await listTrustedOriginsForAdmin();
  const full = added >= MAX_ADDED_ORIGINS;
  return (
    <>
      <PageHeader title={TITLE} description={DESCRIPTION} />
      <WhatItMeans />
      {rows.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle asChild>
              <h2>Origins</h2>
            </CardTitle>
            <CardDescription>
              {added} of {MAX_ADDED_ORIGINS} added here
              {full ? ": remove one to add another." : "."}
            </CardDescription>
            {full ? null : (
              <CardAction>
                <AddOriginDialog />
              </CardAction>
            )}
          </CardHeader>
          <CardContent>
            <OriginsTable rows={rows} />
          </CardContent>
        </Card>
      ) : (
        <Empty>
          <EmptyMedia>
            <GlobeIcon />
          </EmptyMedia>
          <EmptyTitle asChild>
            <h2>No trusted origins</h2>
          </EmptyTitle>
          <EmptyDescription>
            Only this server's own pages can post to sign-in. Add an app's origin if it shares the
            session cookie, or sends people here and expects them back.
          </EmptyDescription>
          <EmptyActions>
            <AddOriginDialog />
          </EmptyActions>
        </Empty>
      )}
    </>
  );
}
