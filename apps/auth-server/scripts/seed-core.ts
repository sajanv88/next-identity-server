import {
  type Executor,
  findOAuthClientsByName,
  getUserSecurityByEmail,
  listOAuthClients,
  updateUserAccess,
} from "@repo/db";
import type { Auth } from "@/shared/auth/auth-config";
import { oidcClientDefaults } from "@/shared/auth/oidc-client-defaults";
import {
  MANAGEMENT_SCOPES,
  ORGANIZATION_DIRECTORY_SCOPE,
  ORGANIZATION_SCOPES,
} from "@/shared/config/management";

// The local seed: an admin, and the example client's OIDC registration. Everything goes
// through Better Auth as the app does it (sign-up, sign-in, the plugin's admin endpoint), except
// the two flags no endpoint sets: the admin role and the confirmed email. Safe to run again:
// an existing admin and an existing client are found, not made twice.

export type SeedInput = {
  admin: { email: string; password: string; name: string };
  /** `postLogoutRedirectUri`: where the example returns after signing out here too. */
  client: { name: string; redirectUri: string; postLogoutRedirectUri: string };
};

export type SeedResult = {
  admin: { email: string; status: "created" | "existing" };
  /** "updated": it existed without the post-logout address, which was added. */
  client: { clientId: string; status: "created" | "existing" | "updated" };
};

/** A problem the person running the seed can fix; its message says how. */
export class SeedError extends Error {}

/** `name=value` pairs from a response's Set-Cookie headers, as a request's Cookie header. */
function cookieHeaderFrom(response: Headers): Headers {
  const pairs = response.getSetCookie().map((cookie) => cookie.split(";")[0] ?? "");
  return new Headers({ cookie: pairs.filter((pair) => pair.includes("=")).join("; ") });
}

export async function seed(auth: Auth, database: Executor, input: SeedInput): Promise<SeedResult> {
  const { email, password, name } = input.admin;

  let adminStatus: SeedResult["admin"]["status"] = "existing";
  if (!(await getUserSecurityByEmail(database, email))) {
    // Sends a confirmation email to nobody (the seed's sender drops it); confirmed below.
    await auth.api.signUpEmail({ body: { email, password, name } });
    adminStatus = "created";
  }
  const admin = await updateUserAccess(database, email, { role: "admin", emailVerified: true });
  if (!admin) throw new SeedError(`${email} couldn't be created.`);
  if (admin.twoFactorEnabled) {
    throw new SeedError(`${email} has two-factor on, so the seed can't sign in as it.`);
  }

  // The plugin creates clients for a signed-in admin only.
  let session: Headers;
  try {
    const { headers } = await auth.api.signInEmail({
      body: { email, password },
      returnHeaders: true,
    });
    session = cookieHeaderFrom(headers);
  } catch {
    throw new SeedError(
      `Couldn't sign in as ${email}. If it already existed, SEED_ADMIN_PASSWORD must be its password.`,
    );
  }

  try {
    const existing = (await listOAuthClients(database, { limit: 100 })).find(
      (client) =>
        client.name === input.client.name && client.redirectUris.includes(input.client.redirectUri),
    );
    if (existing) {
      // Seeded before the example signed out here too: add its post-logout address.
      const registration = (await findOAuthClientsByName(database, input.client.name)).find(
        (client) => client.clientId === existing.clientId,
      );
      const afterLogout = registration?.postLogoutRedirectUris ?? [];
      if (afterLogout.includes(input.client.postLogoutRedirectUri)) {
        return {
          admin: { email, status: adminStatus },
          client: { clientId: existing.clientId, status: "existing" },
        };
      }
      await auth.api.adminUpdateOAuthClient({
        headers: session,
        body: {
          client_id: existing.clientId,
          update: {
            enable_end_session: true,
            post_logout_redirect_uris: [...afterLogout, input.client.postLogoutRedirectUri],
          },
        },
      });
      return {
        admin: { email, status: adminStatus },
        client: { clientId: existing.clientId, status: "updated" },
      };
    }
    const client = await auth.api.adminCreateOAuthClient({
      headers: session,
      body: {
        ...oidcClientDefaults(),
        client_name: input.client.name,
        redirect_uris: [input.client.redirectUri],
        post_logout_redirect_uris: [input.client.postLogoutRedirectUri],
        // Public, like the example: PKCE only, no secret to keep.
        token_endpoint_auth_method: "none",
      },
    });
    return {
      admin: { email, status: adminStatus },
      client: { clientId: client.client_id, status: "created" },
    };
  } finally {
    // Leave no session behind.
    await auth.api.signOut({ headers: session }).catch(() => undefined);
  }
}

/**
 * The client of an example app on one of nextidp's other languages (apps/example-py,
 * apps/example-dotnet, apps/example-go): a confidential web app on its origin, which comes back to its home page
 * after signing out here too. No back-channel logout URI: the plugin takes only https ones on a
 * public address, which a local run doesn't have.
 */
export function exampleWebClient(name: string, origin: string) {
  const { origin: base } = new URL(origin);
  return {
    type: "web" as const,
    name,
    redirectUris: [`${base}/auth/callback`],
    postLogoutRedirectUris: [`${base}/`],
  };
}

/**
 * A service that manages accounts through the management API (MANAGEMENT_API=true), as a
 * product's operator console would: both scopes, the organization API's too when it's on, the
 * API, nothing else. The E2E suite plays it, also as the platform.
 */
export function exampleManagementClient(
  resource: string,
  organizationApi = false,
  directory = false,
) {
  return {
    type: "machine" as const,
    name: "Example operator console",
    scopes: [
      MANAGEMENT_SCOPES.read,
      MANAGEMENT_SCOPES.manage,
      ...(organizationApi ? Object.values(ORGANIZATION_SCOPES) : []),
      // Directory sync's tokens, when SCIM is on (the E2E suite's 20-directory-sync.feature).
      ...(organizationApi && directory ? [ORGANIZATION_DIRECTORY_SCOPE] : []),
    ],
    resources: [resource],
  };
}

/** The scope the example MCP server's tool needs, and passes on to its orders API. */
export const EXAMPLE_MCP_SCOPE = "orders:read";

/**
 * apps/example-mcp's two APIs, from its origin (EXAMPLE_MCP_URL): the MCP server, and the
 * orders API its tool calls.
 */
export function exampleMcpResources(origin: string): { mcp: string; orders: string } {
  const base = new URL(origin).origin;
  return { mcp: `${base}/mcp`, orders: `${base}/orders` };
}

/**
 * The example MCP server's own client, for the provisioning file: confidential, with a token
 * exchange policy from its MCP API to the orders API. Its tokens come from people signing in
 * through MCP clients, which register themselves (CLIENT_REGISTRATION).
 */
export function exampleMcpClient(origin: string) {
  const { mcp, orders } = exampleMcpResources(origin);
  return {
    type: "machine" as const,
    name: "Example MCP server",
    scopes: [EXAMPLE_MCP_SCOPE],
    resources: [orders],
    tokenExchange: [{ from: mcp, to: [orders], scopes: [EXAMPLE_MCP_SCOPE] }],
  };
}
