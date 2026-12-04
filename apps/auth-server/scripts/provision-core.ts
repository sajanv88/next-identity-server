import {
  type Executor,
  findOAuthClientsByName,
  getUserSecurityByEmail,
  type OAuthClientRegistration,
} from "@repo/db";
import { makeSignature } from "better-auth/crypto";
import * as v from "valibot";
import type { Auth } from "@/shared/auth/auth-config";
import { machineClientDefaults, oidcClientDefaults } from "@/shared/auth/oidc-client-defaults";
import {
  POLICY_KEY,
  TOKEN_EXCHANGE_GRANT,
  type TokenExchangePolicy,
  TokenExchangePolicySchema,
} from "@/shared/auth/token-exchange-policy";
import type { OAuthApiConfig } from "@/shared/config/env";
import { MANAGEMENT_SCOPE_PREFIX } from "@/shared/config/management";

// Provisioning: the OIDC clients a deployment needs (one per platform zone, one per service
// that calls APIs as itself), declared in a JSON file and made to match it. Everything goes
// through the plugin's admin endpoints, as the admin screen does, so secrets are hashed and
// URIs checked the same way. Safe to run again: a client is found by its name and updated.
// Nothing is deleted: a client removed from the file stays until an admin deletes it.

/** A problem the person running the script can fix; its message says how. */
export class ProvisionError extends Error {}

const Name = v.pipe(v.string(), v.trim(), v.nonEmpty("needs a name"), v.maxLength(100));
const Uri = v.pipe(v.string(), v.url("must be a full URL"));
const Names = v.pipe(v.array(v.pipe(v.string(), v.nonEmpty())), v.maxLength(50));

/** An app that signs people in: a zone's BFF, or any server-side app with a secret. */
const WebClientSchema = v.object({
  type: v.literal("web"),
  name: Name,
  redirectUris: v.pipe(v.array(Uri), v.minLength(1, "needs at least one redirect URI")),
  postLogoutRedirectUris: v.optional(v.array(Uri), []),
  /** Where the server POSTs a logout token when the user's session ends (https, or loopback). */
  backchannelLogoutUri: v.optional(Uri),
  /** The platform's own app: no consent screen. Never for someone else's app. */
  firstParty: v.optional(v.boolean(), false),
  /** API scopes (OAUTH_API_SCOPES) it may ask for, beside the OpenID Connect ones. */
  scopes: v.optional(Names, []),
  /** APIs (OAUTH_RESOURCES) it may ask tokens for. */
  resources: v.optional(Names, []),
  /** Token exchange (RFC 8693): which tokens it may trade for which APIs' (token-exchange.ts). */
  tokenExchange: v.optional(TokenExchangePolicySchema, []),
});

/** A service that calls APIs as itself, with client credentials. */
const MachineClientSchema = v.object({
  type: v.literal("machine"),
  name: Name,
  scopes: v.pipe(Names, v.minLength(1, "needs at least one scope")),
  resources: v.optional(Names, []),
  /** An MCP server's own client: the tokens it was sent, traded for another API's. */
  tokenExchange: v.optional(TokenExchangePolicySchema, []),
});

export const ProvisionFileSchema = v.pipe(
  v.object({
    clients: v.pipe(
      v.array(v.variant("type", [WebClientSchema, MachineClientSchema])),
      v.maxLength(100),
    ),
  }),
  v.check(
    ({ clients }) => new Set(clients.map((client) => client.name)).size === clients.length,
    "each client needs its own name: the name is how a later run finds it",
  ),
);

export type ProvisionFile = v.InferOutput<typeof ProvisionFileSchema>;
type ClientSpec = ProvisionFile["clients"][number];

export type ProvisionResult = {
  name: string;
  clientId: string;
  status: "created" | "updated";
  /** Only for a client created now: shown once, never stored in the clear. */
  clientSecret?: string;
};

/** The file's contents, checked; errors name the client and the field. */
export function parseProvisionFile(input: unknown): ProvisionFile {
  const parsed = v.safeParse(ProvisionFileSchema, input);
  if (parsed.success) return parsed.output;
  const lines = parsed.issues.map((issue) => {
    const path = issue.path?.map((item) => String(item.key)).join(".") ?? "file";
    return `${path}: ${issue.message}`;
  });
  throw new ProvisionError(`The clients file isn't valid:\n  - ${lines.join("\n  - ")}`);
}

/** Every scope and API named in the file must be one this server offers. */
function checkAgainstServer(file: ProvisionFile, oauth: OAuthApiConfig): void {
  const problems: string[] = [];
  for (const client of file.clients) {
    for (const scope of client.scopes) {
      if (!oauth.apiScopes.includes(scope)) {
        problems.push(`${client.name}: scope "${scope}" isn't in OAUTH_API_SCOPES`);
      }
    }
    for (const resource of client.resources) {
      if (!oauth.resources.includes(resource)) {
        problems.push(`${client.name}: resource "${resource}" isn't in OAUTH_RESOURCES`);
      }
    }
    for (const rule of client.tokenExchange) {
      if (!oauth.resources.includes(rule.from)) {
        problems.push(`${client.name}: tokenExchange from "${rule.from}" isn't in OAUTH_RESOURCES`);
      }
      for (const target of rule.to) {
        if (!client.resources.includes(target)) {
          problems.push(
            `${client.name}: tokenExchange to "${target}" must be in its resources too, so it may get tokens for it`,
          );
        }
      }
      for (const scope of rule.scopes) {
        if (!oauth.apiScopes.includes(scope)) {
          problems.push(`${client.name}: tokenExchange scope "${scope}" isn't in OAUTH_API_SCOPES`);
        }
      }
    }
    problems.push(...managementProblems(client, oauth));
  }
  if (problems.length > 0) throw new ProvisionError(problems.join("\n"));
}

/**
 * The management API is for a service's own token: never a web client's (a person's token),
 * and never passed on by token exchange (a person's again).
 */
function managementProblems(
  client: ProvisionFile["clients"][number],
  oauth: OAuthApiConfig,
): string[] {
  const isManagement = (scope: string) => scope.startsWith(MANAGEMENT_SCOPE_PREFIX);
  const problems: string[] = [];
  if (client.type === "web") {
    if (client.scopes.some(isManagement)) {
      problems.push(`${client.name}: management scopes are for machine clients only`);
    }
    if (oauth.managementResource && client.resources.includes(oauth.managementResource)) {
      problems.push(`${client.name}: the management API is for machine clients only`);
    }
  }
  for (const rule of client.tokenExchange) {
    const targets = [rule.from, ...rule.to];
    if (
      rule.scopes.some(isManagement) ||
      (oauth.managementResource && targets.includes(oauth.managementResource))
    ) {
      problems.push(`${client.name}: tokenExchange can't involve the management API`);
    }
  }
  return problems;
}

/**
 * Request headers carrying a new five-minute session for this admin, as its browser would
 * send them. The plugin creates clients only for a signed-in admin; minting the session
 * directly means an admin with two-factor on can run this too. Whoever runs the script has
 * DATABASE_URL and BETTER_AUTH_SECRET, which already give full control, so it grants nothing
 * new. The caller ends the session.
 */
async function adminSession(
  auth: Auth,
  database: Executor,
  email: string,
): Promise<{ headers: Headers; end: () => Promise<void> }> {
  const user = await getUserSecurityByEmail(database, email);
  if (user?.role !== "admin") {
    throw new ProvisionError(`${email} isn't an admin of this server.`);
  }
  const context = await auth.$context;
  const session = await context.internalAdapter.createSession(user.id, true, {
    expiresAt: new Date(Date.now() + 5 * 60 * 1000),
    userAgent: "provision-clients",
  });
  const signature = await makeSignature(session.token, context.secret);
  const cookie = `${context.authCookies.sessionToken.name}=${encodeURIComponent(
    `${session.token}.${signature}`,
  )}`;
  return {
    headers: new Headers({ cookie }),
    end: () => context.internalAdapter.deleteSession(session.token),
  };
}

/**
 * Marks a client this script created, in its metadata. Only marked clients are updated: a
 * client an admin registered on the admin screen under the same name (someone else's app) is
 * never made first-party or linked to the APIs by accident.
 */
const PROVISIONED_BY = "clients:provision";

/**
 * What the script keeps in a client's metadata: its mark, and its token exchange policy when
 * it has one. Written whole on every run, so a policy taken out of the file goes.
 */
function metadataFor(policy: TokenExchangePolicy): Record<string, unknown> {
  return {
    provisioned_by: PROVISIONED_BY,
    ...(policy.length > 0 ? { [POLICY_KEY]: policy } : {}),
  };
}

/** The grant types a client has: its kind's, and token exchange when it has a policy. */
function grantTypesFor(spec: ClientSpec): string[] {
  const base =
    spec.type === "machine"
      ? machineClientDefaults(spec.scopes).grant_types
      : oidcClientDefaults(spec.scopes).grant_types;
  return spec.tokenExchange.length > 0 ? [...base, TOKEN_EXCHANGE_GRANT] : [...base];
}

function kindOf(existing: OAuthClientRegistration): ClientSpec["type"] {
  return existing.grantTypes?.includes("client_credentials") ? "machine" : "web";
}

/** Why the file can't be applied to this existing client, or undefined when it can. */
function refusal(spec: ClientSpec, existing: OAuthClientRegistration): string | undefined {
  if (existing.metadata?.provisioned_by !== PROVISIONED_BY) {
    return `${spec.name} exists but wasn't created by this script (it was registered on the admin screen). Rename it there, or give the file's client another name.`;
  }
  if (kindOf(existing) !== spec.type) {
    return `${spec.name} exists as a ${kindOf(existing)} client; the file says ${spec.type}. Delete it on the admin screen first, then run this again.`;
  }
  if (spec.type === "web") {
    // The plugin's update can replace these but not clear them, so a removal would silently
    // leave the old value working.
    if (existing.postLogoutRedirectUris.length > 0 && spec.postLogoutRedirectUris.length === 0) {
      return `${spec.name}: the file removes its post-logout redirect URIs, which can't be cleared. Delete the client on the admin screen and run this again, or keep at least one.`;
    }
    if (existing.backchannelLogoutUri && !spec.backchannelLogoutUri) {
      return `${spec.name}: the file removes its back-channel logout URI, which can't be cleared. Delete the client on the admin screen and run this again, or keep it.`;
    }
  }
  return undefined;
}

async function create(auth: Auth, headers: Headers, spec: ClientSpec): Promise<ProvisionResult> {
  const body =
    spec.type === "machine"
      ? { ...machineClientDefaults(spec.scopes), client_name: spec.name }
      : {
          ...oidcClientDefaults(spec.scopes),
          client_name: spec.name,
          redirect_uris: spec.redirectUris,
          token_endpoint_auth_method: "client_secret_basic" as const,
          skip_consent: spec.firstParty,
          ...(spec.postLogoutRedirectUris.length > 0
            ? { post_logout_redirect_uris: spec.postLogoutRedirectUris }
            : {}),
          ...(spec.backchannelLogoutUri
            ? { backchannel_logout_uri: spec.backchannelLogoutUri }
            : {}),
        };
  const client = await auth.api.adminCreateOAuthClient({
    headers,
    body: {
      ...body,
      grant_types: grantTypesFor(spec),
      ...(spec.resources.length > 0 ? { resources: spec.resources } : {}),
      metadata: metadataFor(spec.tokenExchange),
    },
  });
  return {
    name: spec.name,
    clientId: client.client_id,
    status: "created",
    ...(client.client_secret ? { clientSecret: client.client_secret } : {}),
  };
}

async function update(
  auth: Auth,
  headers: Headers,
  spec: ClientSpec,
  existing: OAuthClientRegistration,
): Promise<ProvisionResult> {
  const changes =
    spec.type === "machine"
      ? {
          scope: machineClientDefaults(spec.scopes).scope,
          client_credentials_scopes: spec.scopes,
        }
      : {
          scope: oidcClientDefaults(spec.scopes).scope,
          redirect_uris: spec.redirectUris,
          skip_consent: spec.firstParty,
          // On for clients made before the defaults turned it on.
          enable_end_session: true,
          ...(spec.postLogoutRedirectUris.length > 0
            ? { post_logout_redirect_uris: spec.postLogoutRedirectUris }
            : {}),
          ...(spec.backchannelLogoutUri
            ? { backchannel_logout_uri: spec.backchannelLogoutUri }
            : {}),
        };
  await auth.api.adminUpdateOAuthClient({
    headers,
    body: {
      client_id: existing.clientId,
      update: {
        ...changes,
        grant_types: grantTypesFor(spec),
        metadata: metadataFor(spec.tokenExchange),
      },
    },
  });

  const params = (identifier: string) => ({ identifier, client_id: existing.clientId });
  for (const resource of spec.resources.filter((r) => !existing.resources.includes(r))) {
    await auth.api.adminLinkClientResource({ headers, params: params(resource) });
  }
  for (const resource of existing.resources.filter((r) => !spec.resources.includes(r))) {
    await auth.api.adminUnlinkClientResource({ headers, params: params(resource) });
  }
  return { name: spec.name, clientId: existing.clientId, status: "updated" };
}

export async function provision(
  auth: Auth,
  database: Executor,
  input: { adminEmail: string; file: ProvisionFile; oauth: OAuthApiConfig },
): Promise<ProvisionResult[]> {
  checkAgainstServer(input.file, input.oauth);

  // Every client is checked before any is changed, so a refusal leaves nothing half done.
  const plan: { spec: ClientSpec; existing: OAuthClientRegistration | undefined }[] = [];
  const problems: string[] = [];
  for (const spec of input.file.clients) {
    const found = await findOAuthClientsByName(database, spec.name);
    const [existing] = found;
    if (found.length > 1) {
      problems.push(
        `${found.length} clients are named ${spec.name}; delete the extra ones on the admin screen.`,
      );
    } else {
      const reason = existing ? refusal(spec, existing) : undefined;
      if (reason) problems.push(reason);
    }
    plan.push({ spec, existing });
  }
  if (problems.length > 0) throw new ProvisionError(problems.join("\n"));

  const session = await adminSession(auth, database, input.adminEmail);
  try {
    const results: ProvisionResult[] = [];
    for (const { spec, existing } of plan) {
      results.push(
        existing
          ? await update(auth, session.headers, spec, existing)
          : await create(auth, session.headers, spec),
      );
    }
    return results;
  } finally {
    await session.end();
  }
}
