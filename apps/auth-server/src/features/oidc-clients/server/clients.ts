import "server-only";
import {
  countOAuthClients,
  db,
  type Executor,
  listOAuthClients,
  type OAuthClientSummary,
  setSelfRegisteredClientDisabled,
} from "@repo/db";
import type { Auth } from "@/shared/auth/auth-config";
import {
  isProvisioned,
  machineClientDefaults,
  oidcClientDefaults,
} from "@/shared/auth/oidc-client-defaults";
import { requireAdmin } from "@/shared/auth/session";
import { tokenExchangePolicyOf } from "@/shared/auth/token-exchange-policy";
import { isServiceOnlyScope } from "@/shared/config/management";
import { pageOffset, pageWindow } from "@/shared/validation/paging";
import type { WebhookEvents } from "@/shared/webhooks/emitter";
import {
  CLIENTS_PER_PAGE,
  type CreateClientInput,
  type UpdateClientInput,
} from "../schemas/client";
import type {
  ClientCredentials,
  ClientKind,
  ClientProblem,
  ClientResult,
  ClientRow,
  ClientsPage,
} from "../types";
import { apiScopesOf } from "./api-access";

// Managing OIDC clients through @better-auth/oauth-provider, which hashes the secrets and
// checks redirect URIs. Its client endpoints check the admin session again themselves
// (`clientPrivileges`), so these are safe whoever calls them; the actions call them after
// requireAdmin and valibot.

export const CLIENTS_PATH = "/admin/clients";

/** A service has client credentials and no code flow; an app is public without a secret. */
export function kindOf(
  client: Pick<OAuthClientSummary, "grantTypes" | "tokenEndpointAuthMethod">,
): ClientKind {
  const grants = client.grantTypes ?? [];
  if (grants.includes("client_credentials") && !grants.includes("authorization_code")) {
    return "service";
  }
  return client.tokenEndpointAuthMethod === "none" ? "public" : "confidential";
}

export function toClientRow(client: OAuthClientSummary): ClientRow {
  const kind = kindOf(client);
  const scopes = apiScopesOf(client.scopes);
  return {
    id: client.id,
    clientId: client.clientId,
    name: client.name ?? client.clientId,
    kind,
    redirectUris: client.redirectUris,
    disabled: client.disabled,
    origin: client.origin,
    tokenExchange: tokenExchangePolicyOf(client.metadata).map(
      (rule) => `${rule.from} → ${rule.to.join(", ")} (${rule.scopes.join(" ")})`,
    ),
    apis: client.resources,
    // No person can grant a service-only scope, so an app that signs people in never has one.
    scopes: kind === "service" ? scopes : scopes.filter((scope) => !isServiceOnlyScope(scope)),
    provisioned: isProvisioned(client.metadata),
    createdAt: client.createdAt.toISOString(),
  };
}

/**
 * Disables or enables a client that registered itself, straight in the database: the plugin's
 * update refuses a client it doesn't own (its document or its registration does), and deleting
 * one is no use, as it would register again. A disabled one signs no one in and gets no tokens.
 */
export async function setSelfRegisteredClientDisabledByAdmin(
  deps: { database: Executor; webhooks: WebhookEvents; actorUserId: string },
  clientId: string,
  disabled: boolean,
): Promise<ClientResult<{ disabled: boolean }>> {
  if (!(await setSelfRegisteredClientDisabled(deps.database, clientId, disabled))) {
    return { ok: false, problem: "not-found" };
  }
  await deps.webhooks.emit(disabled ? "client.disabled" : "client.enabled", {
    client_id: clientId,
    actor_user_id: deps.actorUserId,
  });
  return { ok: true, value: { disabled } };
}

/**
 * One page of the admin list, newest first. A page past the end is the last one, so the
 * caller can send the browser there. Checks the admin session itself.
 */
export async function listClientsForAdmin(page: number): Promise<ClientsPage> {
  await requireAdmin(CLIENTS_PATH);
  const window = pageWindow(page, await countOAuthClients(db), CLIENTS_PER_PAGE);
  const rows = await listOAuthClients(db, {
    limit: CLIENTS_PER_PAGE,
    offset: pageOffset(window),
  });
  return { ...window, clients: rows.map(toClientRow) };
}

/** The plugin's errors, as something the screen can say. */
function problemFrom(error: unknown): ClientProblem {
  const body = (error as { body?: { error?: unknown; code?: unknown } } | null)?.body;
  if (body?.error === "invalid_redirect_uri" || body?.code === "VALIDATION_ERROR") {
    return "invalid-redirect-uri";
  }
  if (body?.error === "not_found") return "not-found";
  if (body?.error === "invalid_client") return "not-confidential";
  const status = (error as { statusCode?: unknown } | null)?.statusCode;
  if (status === 401 || status === 403) return "not-allowed";
  return "failed";
}

/** The plugin's status and error code, for the log: no values the admin typed. */
function refusal(error: unknown): string {
  const failure = error as { statusCode?: unknown; body?: { error?: unknown; code?: unknown } };
  return `status ${String(failure?.statusCode)}, ${String(failure?.body?.error ?? failure?.body?.code)}`;
}

async function attempt<T>(run: () => Promise<T>): Promise<ClientResult<T>> {
  try {
    return { ok: true, value: await run() };
  } catch (error) {
    const problem = problemFrom(error);
    // Every refusal is in the log, so a form that says "try again" can always be explained.
    if (problem === "failed") console.error("oidc-clients: the plugin refused", error);
    else console.warn(`oidc-clients: refused as ${problem} (${refusal(error)})`);
    return { ok: false, problem };
  }
}

/**
 * A new client. Public ones get no secret; confidential ones and services get one, returned
 * only here. Its APIs are linked by the plugin in the same request.
 */
export function createClient(
  auth: Auth,
  headers: Headers,
  input: CreateClientInput,
): Promise<ClientResult<ClientCredentials>> {
  return attempt(async () => {
    const resources = input.apis.length > 0 ? { resources: input.apis } : {};
    const body =
      input.kind === "service"
        ? { ...machineClientDefaults(input.scopes), client_name: input.name, ...resources }
        : {
            ...oidcClientDefaults(input.scopes),
            client_name: input.name,
            redirect_uris: input.redirectUris,
            token_endpoint_auth_method:
              input.kind === "public" ? ("none" as const) : ("client_secret_basic" as const),
            ...resources,
          };
    const client = await auth.api.adminCreateOAuthClient({ headers, body });
    return {
      name: client.client_name ?? input.name,
      clientId: client.client_id,
      clientSecret: client.client_secret,
    };
  });
}

/**
 * A client's new name, redirect URIs (an app's), API scopes and APIs. The plugin checks the
 * URIs as it does on create, and that the client is the admins'. Its kind and secret stay.
 *
 * The scopes and the name are one update; each API added or removed is a request of its own,
 * after it. If one fails, what came before it is saved, and saving the form again finishes
 * the job, as the links are compared with the client as it is then.
 */
export function updateClient(
  auth: Auth,
  headers: Headers,
  input: UpdateClientInput,
  existing: OAuthClientSummary,
): Promise<ClientResult<null>> {
  if (existing.origin !== "admin") return Promise.resolve({ ok: false, problem: "not-allowed" });
  if (isProvisioned(existing.metadata)) {
    return Promise.resolve({ ok: false, problem: "provisioned" });
  }
  return attempt(async () => {
    const update =
      "redirectUris" in input
        ? {
            client_name: input.name,
            redirect_uris: input.redirectUris,
            scope: oidcClientDefaults(input.scopes).scope,
          }
        : {
            client_name: input.name,
            scope: machineClientDefaults(input.scopes).scope,
            client_credentials_scopes: input.scopes,
          };
    await auth.api.adminUpdateOAuthClient({
      headers,
      body: { client_id: input.clientId, update },
    });
    const params = (identifier: string) => ({ identifier, client_id: input.clientId });
    for (const api of input.apis.filter((a) => !existing.resources.includes(a))) {
      await auth.api.adminLinkClientResource({ headers, params: params(api) });
    }
    for (const api of existing.resources.filter((a) => !input.apis.includes(a))) {
      await auth.api.adminUnlinkClientResource({ headers, params: params(api) });
    }
    return null;
  });
}

/** A new secret for a confidential client. The old one stops working at once. */
export function rotateClientSecret(
  auth: Auth,
  headers: Headers,
  clientId: string,
): Promise<ClientResult<ClientCredentials>> {
  return attempt(async () => {
    const client = await auth.api.rotateClientSecret({ headers, body: { client_id: clientId } });
    return {
      name: client.client_name ?? clientId,
      clientId: client.client_id,
      clientSecret: client.client_secret,
    };
  });
}

/** Deletes a client, with its consents and tokens (the tables cascade). */
export function deleteClient(
  auth: Auth,
  headers: Headers,
  clientId: string,
): Promise<ClientResult<null>> {
  return attempt(async () => {
    await auth.api.deleteOAuthClient({ headers, body: { client_id: clientId } });
    return null;
  });
}
