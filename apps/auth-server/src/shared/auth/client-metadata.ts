import { cimd } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "@better-auth/cimd/node";
import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";
import { type Executor, linkClientToResources } from "@repo/db";
import type { OAuthApiConfig } from "@/shared/config/env";
import { mcpClientHostAllowed } from "@/shared/config/env-schema";

/** How a discovered client is told apart: `client_discovery_id` on its row. */
export const CLIENT_METADATA_DOCUMENT = "cimd";

/**
 * MCP clients that sign in with a Client ID Metadata Document: an https URL as `client_id`,
 * where a JSON document names the client and its redirect URIs. Better Auth's `cimd` plugin
 * fetches and checks it (resolving the host once, refusing private addresses and redirects,
 * 5 seconds, 5 KB, the MCP 2026-07-28 profile) and keeps the client in `oauth_clients`.
 *
 * Only from the hosts MCP_CLIENT_HOSTS allows, and nothing at all when it's empty: a stored
 * client is then refused too, as the plugin fails closed without its discovery. A discovered
 * client never skips consent and gets no client-credentials scopes (the plugin's rules); the
 * APIs it may ask tokens for are the MCP servers only, linked here when it's created (the
 * plugin's own default resources would link admin-made clients as well), and kept in step
 * with the settings when the server starts (`syncSelfRegisteredClientResources`).
 *
 * `fetch` is the plugin's Node transport; tests pass one that plays the client's host.
 */
export function clientMetadataDocuments(
  oauth: OAuthApiConfig,
  database: Executor,
  fetch: ClientMetadataResourceFetch = fetchClientMetadataResource,
  onCreated?: (client: { clientId: string; tokenEndpointAuthMethod?: string | null }) => void,
) {
  if (oauth.mcpClientHosts.allowed === "none") return [];
  return [
    cimd({
      fetchClientMetadataResource: fetch,
      metadataProfile: "mcp-2026-07-28",
      // A document host that's down for a while doesn't sign everyone out of its client.
      metadataStaleIfError: "6h",
      isMetadataDocumentUrlAllowed: (url) =>
        mcpClientHostAllowed(oauth.mcpClientHosts, new URL(url).hostname),
      onClientCreated: async ({ client }) => {
        await linkClientToResources(database, client.clientId, oauth.mcpResources);
        onCreated?.(client);
      },
    }),
  ];
}
