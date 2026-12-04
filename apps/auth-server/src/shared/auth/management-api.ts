import { getOAuthProviderApi, type OAuthOptions, type Scope } from "@better-auth/oauth-provider";
import {
  type Executor,
  getUserDetail,
  getUserSecurityByEmail,
  recordAdminAction,
  revokeUserOAuthTokens,
  type UserDetail,
  userStatus,
} from "@repo/db";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint } from "better-auth/api";
import * as v from "valibot";
import type { ServerEnv } from "@/shared/config/env";
import { MANAGEMENT_PATH, MANAGEMENT_SCOPES, managementResource } from "@/shared/config/management";
import { accountDisabledTemplate, accountEnabledTemplate, type EmailContent } from "@/shared/email";
import { AUTH_PAGES } from "./auth-pages";

// The management API: what a service may do to people's accounts with its own token, for a
// product built on this server whose operators manage accounts from their own screens. Off
// unless MANAGEMENT_API=true; then it's an API like any in OAUTH_RESOURCES, at
// <BETTER_AUTH_URL>/api/auth/management, with two scopes. A client gets a token for it only
// when an admin linked the client to it and gave it the scopes (client credentials), so it's
// deny by default twice over.
//
// Only a service's own token: a person's token, even with the scope, is refused, because
// these act on other people's accounts. Admin accounts are refused too: an admin is managed
// on this server's own admin pages, by another admin, so a service can't lock the admins out.
// Every change goes into the admin_actions log with the client as the actor, and the person
// is emailed as when an admin does it.

/** How long a disabled account can be kept out by one call: a year, as the admin pages. */
const LONGEST_DISABLE_SECONDS = 365 * 24 * 60 * 60;

const UserIdSchema = v.pipe(v.string(), v.uuid("must be a user id"));

const LookupSchema = v.union([
  v.object({ id: UserIdSchema }),
  v.object({ email: v.pipe(v.string(), v.trim(), v.email(), v.maxLength(320)) }),
]);

const UserActionSchema = v.object({ userId: UserIdSchema });

const DisableSchema = v.object({
  userId: UserIdSchema,
  /** When the account opens again (ISO 8601, in the future, within a year); none: until enabled. */
  until: v.optional(v.pipe(v.string(), v.isoTimestamp("must be an ISO 8601 time"))),
  /** Why, for the admins: never shown to the person. */
  reason: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(500))),
});

/** An account as the API shows it: no secrets, no reason the admins wrote. */
export type ManagedUser = {
  id: string;
  email: string;
  name: string;
  emailVerified: boolean;
  status: "active" | "disabled" | "unconfirmed";
  /** When a disabled account opens again; null when it's disabled until enabled, or not disabled. */
  disabledUntil: string | null;
  twoFactorEnabled: boolean;
  createdAt: string;
  /** When one of its sessions was last used; null when none is left. */
  lastActiveAt: string | null;
};

function managed(user: UserDetail): ManagedUser {
  const status = userStatus(user);
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    emailVerified: user.emailVerified,
    status,
    disabledUntil: status === "disabled" && user.banExpires ? user.banExpires.toISOString() : null,
    twoFactorEnabled: user.twoFactorEnabled ?? false,
    createdAt: user.createdAt.toISOString(),
    lastActiveAt: user.lastActiveAt ? user.lastActiveAt.toISOString() : null,
  };
}

function audiences(aud: unknown): string[] {
  if (typeof aud === "string") return [aud];
  return Array.isArray(aud) ? aud.filter((item): item is string => typeof item === "string") : [];
}

/** A Bearer challenge (RFC 6750) naming the scope the call needs. */
function challenge(
  status: "UNAUTHORIZED" | "FORBIDDEN",
  error: "invalid_token" | "insufficient_scope",
  description: string,
  scope: string,
): APIError {
  return new APIError(
    status,
    { error, error_description: description },
    {
      "WWW-Authenticate": `Bearer error="${error}", error_description="${description}", scope="${scope}"`,
      "Cache-Control": "no-store",
    },
  );
}

function refuse(
  status: "BAD_REQUEST" | "FORBIDDEN" | "NOT_FOUND",
  error: string,
  description: string,
) {
  return new APIError(status, { error, error_description: description });
}

/** The provider's own options, as its token endpoint validates tokens with them. */
function providerOptions(context: { getPlugin: (id: string) => unknown }): OAuthOptions<Scope[]> {
  const provider = context.getPlugin("oauth-provider") as {
    options?: OAuthOptions<Scope[]>;
  } | null;
  if (!provider?.options) throw new APIError("INTERNAL_SERVER_ERROR");
  return provider.options;
}

/** A Better Auth endpoint's context, as the OAuth plugin's API takes it. */
type EndpointContext = Parameters<typeof getOAuthProviderApi>[0];

export type ManagementDeps = {
  env: Pick<ServerEnv, "appName" | "emailLogoUrl" | "betterAuthUrl">;
  database: Executor;
  sendEmail: (to: string, email: Promise<EmailContent>) => void;
};

/** The management API's endpoints. Only with MANAGEMENT_API=true; after oauthProvider. */
export function managementApi({ env, database, sendEmail }: ManagementDeps): BetterAuthPlugin {
  const resource = managementResource(env.betterAuthUrl);
  const brand = { appName: env.appName, logoUrl: env.emailLogoUrl };
  const untilFormat = new Intl.DateTimeFormat("en-GB", {
    dateStyle: "long",
    timeStyle: "short",
    timeZone: "UTC",
  });

  /**
   * The calling service, from its Bearer token: ours, active, for this API, a service's own
   * (not a person's), from a client that still exists and isn't disabled, with `scope`.
   */
  async function caller(ctx: EndpointContext, scope: string): Promise<{ clientId: string }> {
    const header = ctx.request?.headers.get("authorization") ?? ctx.headers?.get("authorization");
    const token = /^Bearer ([A-Za-z0-9._~+/-]+=*)$/i.exec(header ?? "")?.[1];
    if (!token)
      throw challenge("UNAUTHORIZED", "invalid_token", "A Bearer token is required.", scope);

    const api = getOAuthProviderApi(ctx, providerOptions(ctx.context), "client_credentials");
    let payload: Record<string, unknown>;
    try {
      payload = await api.validateAccessToken(token);
    } catch {
      payload = { active: false };
    }
    if (payload.active !== true || !audiences(payload.aud).includes(resource)) {
      throw challenge(
        "UNAUTHORIZED",
        "invalid_token",
        "The token isn't active for this API.",
        scope,
      );
    }
    const clientId = typeof payload.client_id === "string" ? payload.client_id : payload.azp;
    if (typeof clientId !== "string") {
      throw challenge("UNAUTHORIZED", "invalid_token", "The token names no client.", scope);
    }
    // A person's token carries their id as `sub`; a service's own, none or its client id.
    if (payload.sub !== undefined && payload.sub !== clientId) {
      throw challenge(
        "FORBIDDEN",
        "insufficient_scope",
        "Only a service's own token (client credentials) may manage accounts.",
        scope,
      );
    }
    const client = await api.getClient(clientId);
    if (!client || client.disabled) {
      throw challenge("UNAUTHORIZED", "invalid_token", "The client is disabled.", scope);
    }
    const scopes = typeof payload.scope === "string" ? payload.scope.split(" ") : [];
    if (!scopes.includes(scope)) {
      throw challenge("FORBIDDEN", "insufficient_scope", `The token needs ${scope}.`, scope);
    }
    return { clientId };
  }

  /** The account to act on: it exists, and isn't an admin's. */
  async function target(userId: string): Promise<UserDetail> {
    const user = await getUserDetail(database, userId);
    if (!user) throw refuse("NOT_FOUND", "not_found", "There's no such account.");
    if (user.role === "admin") {
      throw refuse(
        "FORBIDDEN",
        "admin_account",
        "Admin accounts are managed on this server's admin pages.",
      );
    }
    return user;
  }

  function parse<T extends v.GenericSchema>(schema: T, input: unknown): v.InferOutput<T> {
    const result = v.safeParse(schema, input ?? {});
    if (!result.success) {
      const field = v.getDotPath(result.issues[0]) ?? "body";
      throw refuse("BAD_REQUEST", "invalid_request", `${field} ${result.issues[0].message}`);
    }
    return result.output;
  }

  /** Ends every session, and revokes the tokens apps hold, as the admin pages' sign-out. */
  async function endSessions(ctx: EndpointContext, userId: string) {
    await ctx.context.internalAdapter.deleteUserSessions(userId);
    await revokeUserOAuthTokens(database, userId);
  }

  const json = { method: "POST" as const, metadata: { allowedMediaTypes: ["application/json"] } };

  return {
    id: "management-api",
    endpoints: {
      managementFindUser: createAuthEndpoint(
        `${MANAGEMENT_PATH}/users`,
        { method: "GET" },
        async (ctx) => {
          await caller(ctx, MANAGEMENT_SCOPES.read);
          const query = parse(LookupSchema, ctx.query);
          const id =
            "id" in query ? query.id : (await getUserSecurityByEmail(database, query.email))?.id;
          const user = id ? await getUserDetail(database, id) : undefined;
          if (!user) throw refuse("NOT_FOUND", "not_found", "There's no such account.");
          ctx.setHeader("Cache-Control", "no-store");
          return ctx.json({ user: managed(user) });
        },
      ),

      managementSignOutUser: createAuthEndpoint(
        `${MANAGEMENT_PATH}/users/sign-out`,
        json,
        async (ctx) => {
          const { clientId } = await caller(ctx, MANAGEMENT_SCOPES.manage);
          const { userId } = parse(UserActionSchema, ctx.body);
          await target(userId);
          await endSessions(ctx, userId);
          await recordAdminAction(database, {
            action: "user.sign_out",
            targetUserId: userId,
            actor: { clientId },
          });
          return ctx.json({ ok: true });
        },
      ),

      managementDisableUser: createAuthEndpoint(
        `${MANAGEMENT_PATH}/users/disable`,
        json,
        async (ctx) => {
          const { clientId } = await caller(ctx, MANAGEMENT_SCOPES.manage);
          const input = parse(DisableSchema, ctx.body);
          await target(input.userId);
          const until = input.until ? new Date(input.until) : undefined;
          if (until) {
            const seconds = (until.getTime() - Date.now()) / 1000;
            if (seconds <= 0 || seconds > LONGEST_DISABLE_SECONDS) {
              throw refuse("BAD_REQUEST", "invalid_request", "until must be within the next year.");
            }
          }
          // What the admin plugin's ban-user writes, then its sessions and its apps' tokens.
          const user = await ctx.context.internalAdapter.updateUser(input.userId, {
            banned: true,
            banReason: input.reason || null,
            banExpires: until ?? null,
          });
          await endSessions(ctx, input.userId);
          await recordAdminAction(database, {
            action: "user.disable",
            targetUserId: input.userId,
            actor: { clientId },
            detail: until?.toISOString(),
          });
          sendEmail(
            user.email,
            accountDisabledTemplate({
              ...brand,
              until: until ? `${untilFormat.format(until)} UTC` : undefined,
            }),
          );
          return ctx.json({ ok: true });
        },
      ),

      managementEnableUser: createAuthEndpoint(
        `${MANAGEMENT_PATH}/users/enable`,
        json,
        async (ctx) => {
          const { clientId } = await caller(ctx, MANAGEMENT_SCOPES.manage);
          const { userId } = parse(UserActionSchema, ctx.body);
          const found = await target(userId);
          const wasDisabled = userStatus(found) === "disabled";
          await ctx.context.internalAdapter.updateUser(userId, {
            banned: false,
            banReason: null,
            banExpires: null,
          });
          await recordAdminAction(database, {
            action: "user.enable",
            targetUserId: userId,
            actor: { clientId },
          });
          if (wasDisabled) {
            sendEmail(
              found.email,
              accountEnabledTemplate({
                ...brand,
                loginUrl: `${env.betterAuthUrl}${AUTH_PAGES.login}`,
              }),
            );
          }
          return ctx.json({ ok: true });
        },
      ),
    },
  } satisfies BetterAuthPlugin;
}
