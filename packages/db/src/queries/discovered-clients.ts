import { and, eq, inArray, isNotNull, notInArray, sql } from "drizzle-orm";
import type { Executor } from "../executor";
import { oauthClientResources } from "../schema/oauth-client-resources";
import { oauthClients } from "../schema/oauth-clients";
import { oauthResources } from "../schema/oauth-resources";

// Clients that registered themselves (a Client ID Metadata Document today): the plugin stores
// them with a `client_discovery_id`. The APIs they may ask tokens for are the server's MCP
// servers only, and the plugin's own linking would also link every admin-made client, so
// these are written here instead.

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
 * Makes every discovered client's APIs exactly these: links to them are added, and links to
 * any other API removed (one that's no longer marked an MCP server). Admin-made clients are
 * left alone. Run when the server starts, as the marks come from its settings.
 */
export async function syncDiscoveredClientResources(
  db: Executor,
  identifiers: readonly string[],
): Promise<{ linked: number; unlinked: number }> {
  return db.transaction(async (tx) => {
    const discovered = tx
      .select({ clientId: oauthClients.clientId })
      .from(oauthClients)
      .where(isNotNull(oauthClients.clientDiscoveryId));
    const unlinked = await tx
      .delete(oauthClientResources)
      .where(
        and(
          inArray(oauthClientResources.clientId, discovered),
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
          .where(
            and(
              isNotNull(oauthClients.clientDiscoveryId),
              inArray(oauthResources.identifier, [...identifiers]),
            ),
          ),
      )
      .onConflictDoNothing({
        target: [oauthClientResources.clientId, oauthClientResources.resourceId],
      })
      .returning({ id: oauthClientResources.id });
    return { linked: linked.length, unlinked: unlinked.length };
  });
}

/**
 * Disables or enables a discovered client: its metadata document can't, and deleting it is
 * no use, as the next sign-in through it would create it again. False when there's no
 * discovered client with this id (an admin-made one is changed through the plugin).
 */
export async function setDiscoveredClientDisabled(
  db: Executor,
  clientId: string,
  disabled: boolean,
): Promise<boolean> {
  const updated = await db
    .update(oauthClients)
    .set({ disabled, updatedAt: new Date() })
    .where(and(eq(oauthClients.clientId, clientId), isNotNull(oauthClients.clientDiscoveryId)))
    .returning({ id: oauthClients.id });
  return updated.length > 0;
}
