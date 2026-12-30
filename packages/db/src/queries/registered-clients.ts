import {
  and,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  notExists,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import type { Executor } from "../executor";
import { oauthAccessTokens } from "../schema/oauth-access-tokens";
import { oauthClientResources } from "../schema/oauth-client-resources";
import { oauthClients } from "../schema/oauth-clients";
import { oauthConsents } from "../schema/oauth-consents";
import { oauthRefreshTokens } from "../schema/oauth-refresh-tokens";
import { oauthResources } from "../schema/oauth-resources";

// Clients that registered themselves: through a Client ID Metadata Document (the plugin
// stores those with a `client_discovery_id`) or through dynamic registration (RFC 7591). The
// plugin gives neither an owner, while every client made through its admin endpoints (the
// client screen, provisioning, the seed) is the admins' (`clientReference`). The APIs they may
// ask tokens for are the server's MCP servers only.

/** Who made a client: an admin, its own metadata document, or a dynamic registration. */
export type ClientOrigin = "admin" | "metadata-document" | "registration";

/** The plugin's mark of a client that registered itself: no owner, or a discovery id. */
function selfRegistered() {
  return or(
    isNotNull(oauthClients.clientDiscoveryId),
    and(isNull(oauthClients.userId), isNull(oauthClients.referenceId)),
  );
}

/** A client from dynamic registration: no owner, and no metadata document. */
function registered() {
  return and(
    isNull(oauthClients.clientDiscoveryId),
    isNull(oauthClients.userId),
    isNull(oauthClients.referenceId),
  );
}

/** The origin of a client row, from the same columns the queries here read. */
export function clientOrigin(client: {
  clientDiscoveryId: string | null;
  userId: string | null;
  referenceId: string | null;
}): ClientOrigin {
  if (client.clientDiscoveryId !== null) return "metadata-document";
  return client.userId === null && client.referenceId === null ? "registration" : "admin";
}

/** Links a client to these APIs, skipping links it has and APIs that don't exist. */
export async function linkClientToResources(
  db: Executor,
  clientId: string,
  identifiers: readonly string[],
): Promise<number> {
  if (identifiers.length === 0) return 0;
  const linked = await db
    .insert(oauthClientResources)
    .select(
      db
        .select({
          id: sql<string>`gen_random_uuid()`.as("id"),
          clientId: sql<string>`${clientId}`.as("client_id"),
          resourceId: oauthResources.identifier,
          metadata: sql<null>`null`.as("metadata"),
          createdAt: sql<Date>`now()`.as("created_at"),
        })
        .from(oauthResources)
        .where(inArray(oauthResources.identifier, [...identifiers])),
    )
    .onConflictDoNothing({
      target: [oauthClientResources.clientId, oauthClientResources.resourceId],
    })
    .returning({ id: oauthClientResources.id });
  return linked.length;
}

/**
 * Makes every self-registered client's APIs exactly these: links to them are added, and links
 * to any other API removed (one that's no longer marked an MCP server). Admin-made clients
 * are left alone. Run when the server starts, as the marks come from its settings.
 */
export async function syncSelfRegisteredClientResources(
  db: Executor,
  identifiers: readonly string[],
): Promise<{ linked: number; unlinked: number }> {
  return db.transaction(async (tx) => {
    const ids = tx
      .select({ clientId: oauthClients.clientId })
      .from(oauthClients)
      .where(selfRegistered());
    const unlinked = await tx
      .delete(oauthClientResources)
      .where(
        and(
          inArray(oauthClientResources.clientId, ids),
          identifiers.length > 0
            ? notInArray(oauthClientResources.resourceId, [...identifiers])
            : undefined,
        ),
      )
      .returning({ id: oauthClientResources.id });
    if (identifiers.length === 0) return { linked: 0, unlinked: unlinked.length };
    const linked = await tx
      .insert(oauthClientResources)
      .select(
        tx
          .select({
            id: sql<string>`gen_random_uuid()`.as("id"),
            clientId: oauthClients.clientId,
            resourceId: oauthResources.identifier,
            metadata: sql<null>`null`.as("metadata"),
            createdAt: sql<Date>`now()`.as("created_at"),
          })
          .from(oauthClients)
          .crossJoin(oauthResources)
          .where(and(selfRegistered(), inArray(oauthResources.identifier, [...identifiers]))),
      )
      .onConflictDoNothing({
        target: [oauthClientResources.clientId, oauthClientResources.resourceId],
      })
      .returning({ id: oauthClientResources.id });
    return { linked: linked.length, unlinked: unlinked.length };
  });
}

/**
 * Disables or enables a self-registered client: its document or its registration owns the
 * rest, and deleting it is no use, as it would register again. False when there's no
 * self-registered client with this id (an admin-made one is changed through the plugin).
 */
export async function setSelfRegisteredClientDisabled(
  db: Executor,
  clientId: string,
  disabled: boolean,
): Promise<boolean> {
  const updated = await db
    .update(oauthClients)
    .set({ disabled, updatedAt: new Date() })
    .where(and(eq(oauthClients.clientId, clientId), selfRegistered()))
    .returning({ id: oauthClients.id });
  return updated.length > 0;
}

/**
 * Deletes the clients dynamic registration made before `createdBefore` that nobody ever used:
 * no consent, no access token and no refresh token. MCP clients such as Cursor register again
 * on every reconnect, so most of what open registration makes is never used. Their links and
 * pushed requests go with them (foreign keys). Returns the client IDs deleted.
 */
export async function deleteUnusedRegisteredClients(
  db: Executor,
  createdBefore: Date,
): Promise<string[]> {
  const deleted = await db
    .delete(oauthClients)
    .where(
      and(
        registered(),
        lt(oauthClients.createdAt, createdBefore),
        notExists(
          db
            .select({ one: sql`1` })
            .from(oauthConsents)
            .where(eq(oauthConsents.clientId, oauthClients.clientId)),
        ),
        notExists(
          db
            .select({ one: sql`1` })
            .from(oauthAccessTokens)
            .where(eq(oauthAccessTokens.clientId, oauthClients.clientId)),
        ),
        notExists(
          db
            .select({ one: sql`1` })
            .from(oauthRefreshTokens)
            .where(eq(oauthRefreshTokens.clientId, oauthClients.clientId)),
        ),
      ),
    )
    .returning({ clientId: oauthClients.clientId });
  return deleted.map((row) => row.clientId);
}
