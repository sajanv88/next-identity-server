import { arrayContains, asc, count, desc, eq, inArray } from "drizzle-orm";
import type { Executor } from "../executor";
import { oauthClientResources } from "../schema/oauth-client-resources";
import { type OAuthClient, oauthClients } from "../schema/oauth-clients";
import { type ClientOrigin, clientOrigin } from "./registered-clients";

// Reads of the OAuth clients table for the admin list and the consent screen. Creating,
// rotating and deleting clients go through @better-auth/oauth-provider, which hashes secrets.

/** A row of the admin client list. Never carries the secret, hashed or not. */
export type OAuthClientSummary = Pick<
  OAuthClient,
  | "id"
  | "clientId"
  | "name"
  | "tokenEndpointAuthMethod"
  | "redirectUris"
  | "scopes"
  | "grantTypes"
  | "disabled"
  | "metadata"
  | "createdAt"
> & {
  /** Whether an admin made it, or it registered itself (a metadata document, a registration). */
  origin: ClientOrigin;
  /** The resource identifiers (APIs) it may ask tokens for, sorted. */
  resources: string[];
};

const summaryColumns = {
  id: oauthClients.id,
  clientId: oauthClients.clientId,
  name: oauthClients.name,
  tokenEndpointAuthMethod: oauthClients.tokenEndpointAuthMethod,
  redirectUris: oauthClients.redirectUris,
  scopes: oauthClients.scopes,
  grantTypes: oauthClients.grantTypes,
  disabled: oauthClients.disabled,
  metadata: oauthClients.metadata,
  clientDiscoveryId: oauthClients.clientDiscoveryId,
  userId: oauthClients.userId,
  referenceId: oauthClients.referenceId,
  createdAt: oauthClients.createdAt,
};

/** The rows with their origin and the APIs each is linked to (one query for all of them). */
async function summaries(
  db: Executor,
  rows: Awaited<ReturnType<typeof selectSummaries>>,
): Promise<OAuthClientSummary[]> {
  const links =
    rows.length === 0
      ? []
      : await db
          .select({
            clientId: oauthClientResources.clientId,
            resource: oauthClientResources.resourceId,
          })
          .from(oauthClientResources)
          .where(
            inArray(
              oauthClientResources.clientId,
              rows.map((row) => row.clientId),
            ),
          );
  return rows.map(({ clientDiscoveryId, userId, referenceId, ...client }) => ({
    ...client,
    origin: clientOrigin({ clientDiscoveryId, userId, referenceId }),
    resources: links
      .filter((link) => link.clientId === client.clientId)
      .map((link) => link.resource)
      .sort(),
  }));
}

function selectSummaries(db: Executor) {
  return db.select(summaryColumns).from(oauthClients);
}

/** All clients, newest first, a page at a time (at most 100). */
export async function listOAuthClients(
  db: Executor,
  options: { limit?: number; offset?: number } = {},
): Promise<OAuthClientSummary[]> {
  const limit = Math.min(options.limit ?? 50, 100);
  const rows = await selectSummaries(db)
    .orderBy(desc(oauthClients.createdAt), desc(oauthClients.id))
    .limit(limit)
    .offset(options.offset ?? 0);
  return summaries(db, rows);
}

/** One client as the admin list shows it, for an edit to check against. */
export async function getOAuthClient(
  db: Executor,
  clientId: string,
): Promise<OAuthClientSummary | undefined> {
  const rows = await selectSummaries(db).where(eq(oauthClients.clientId, clientId)).limit(1);
  return (await summaries(db, rows))[0];
}

/** One client by its row id, for its admin page: the client id can be a URL. */
export async function getOAuthClientById(
  db: Executor,
  id: string,
): Promise<OAuthClientSummary | undefined> {
  const rows = await selectSummaries(db).where(eq(oauthClients.id, id)).limit(1);
  return (await summaries(db, rows))[0];
}

/** The services the admins made (client credentials), by name: the clients that may be the platform. */
export async function listAdminServiceClients(db: Executor): Promise<OAuthClientSummary[]> {
  const rows = await selectSummaries(db)
    .where(arrayContains(oauthClients.grantTypes, ["client_credentials"]))
    .orderBy(asc(oauthClients.name), asc(oauthClients.clientId))
    .limit(100);
  return (await summaries(db, rows)).filter((client) => client.origin === "admin");
}

/** How many clients there are, for paging through listOAuthClients. */
export async function countOAuthClients(db: Executor): Promise<number> {
  const [row] = await db.select({ total: count() }).from(oauthClients);
  return row?.total ?? 0;
}

/** A client as the provisioning script compares it: what it is, and the APIs it may ask for. */
export type OAuthClientRegistration = Pick<
  OAuthClient,
  | "clientId"
  | "name"
  | "tokenEndpointAuthMethod"
  | "grantTypes"
  | "disabled"
  | "backchannelLogoutUri"
  | "metadata"
> & {
  /** Where the client may send people after it signs them out; empty when none. */
  postLogoutRedirectUris: string[];
  /** The resource identifiers (APIs) the client is linked to, sorted. */
  resources: string[];
};

/** The clients with exactly this name, oldest first. Names aren't unique, so it's a list. */
export async function findOAuthClientsByName(
  db: Executor,
  name: string,
): Promise<OAuthClientRegistration[]> {
  const clients = await db
    .select({
      clientId: oauthClients.clientId,
      name: oauthClients.name,
      tokenEndpointAuthMethod: oauthClients.tokenEndpointAuthMethod,
      grantTypes: oauthClients.grantTypes,
      disabled: oauthClients.disabled,
      backchannelLogoutUri: oauthClients.backchannelLogoutUri,
      metadata: oauthClients.metadata,
      postLogoutRedirectUris: oauthClients.postLogoutRedirectUris,
    })
    .from(oauthClients)
    .where(eq(oauthClients.name, name))
    .orderBy(asc(oauthClients.createdAt), asc(oauthClients.id));
  if (clients.length === 0) return [];

  const links = await db
    .select({ clientId: oauthClientResources.clientId, resource: oauthClientResources.resourceId })
    .from(oauthClientResources)
    .where(
      inArray(
        oauthClientResources.clientId,
        clients.map((client) => client.clientId),
      ),
    );
  return clients.map((client) => ({
    ...client,
    postLogoutRedirectUris: client.postLogoutRedirectUris ?? [],
    resources: links
      .filter((link) => link.clientId === client.clientId)
      .map((link) => link.resource)
      .sort(),
  }));
}

/**
 * What the consent screen may show about a client: its public metadata only, and whether it
 * registered itself (a Client ID Metadata Document, or a dynamic registration).
 */
export type OAuthClientPublicInfo = Pick<
  OAuthClient,
  "clientId" | "name" | "uri" | "icon" | "policy" | "tos" | "disabled"
> & { origin: ClientOrigin };

export async function getOAuthClientPublicInfo(
  db: Executor,
  clientId: string,
): Promise<OAuthClientPublicInfo | undefined> {
  const [row] = await db
    .select({
      clientId: oauthClients.clientId,
      name: oauthClients.name,
      uri: oauthClients.uri,
      icon: oauthClients.icon,
      policy: oauthClients.policy,
      tos: oauthClients.tos,
      disabled: oauthClients.disabled,
      clientDiscoveryId: oauthClients.clientDiscoveryId,
      userId: oauthClients.userId,
      referenceId: oauthClients.referenceId,
    })
    .from(oauthClients)
    .where(eq(oauthClients.clientId, clientId))
    .limit(1);
  if (!row) return undefined;
  const { clientDiscoveryId, userId, referenceId, ...client } = row;
  return { ...client, origin: clientOrigin({ clientDiscoveryId, userId, referenceId }) };
}
