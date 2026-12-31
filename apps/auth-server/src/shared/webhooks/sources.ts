import type { GenericEndpointContext } from "@better-auth/core";
import { queueAfterTransactionHook } from "@better-auth/core/context";
import { directoryUserAccount, type Executor, ssoProviderOrganization } from "@repo/db";
import type { BetterAuthPlugin } from "better-auth";
import { createAuthMiddleware, isAPIError } from "better-auth/api";
import type { WebhookEvents } from "./emitter";
import type { ProfileChange, UserCreatedVia, WebhookEventData } from "./events";

// Events read from Better Auth's own endpoints, after they answered: what a person changed
// about their sign-in, and the OAuth clients an admin, provisioning or a registration made.

const text = (value: unknown) => (typeof value === "string" && value ? value : undefined);

const bodyOf = (ctx: GenericEndpointContext) => (ctx.body ?? {}) as Record<string, unknown>;

function clientKind(client: Record<string, unknown>): "web" | "public" | "service" {
  const grants = Array.isArray(client.grant_types) ? client.grant_types : [];
  if (grants.includes("client_credentials") && !grants.includes("authorization_code")) {
    return "service";
  }
  return client.token_endpoint_auth_method === "none" ? "public" : "web";
}

type Credential = Pick<
  WebhookEventData["user.credential_changed"],
  "credential_type" | "change_type"
>;

const CREDENTIAL_PATHS: Record<string, Credential> = {
  "/change-password": { credential_type: "password", change_type: "update" },
  "/passkey/verify-registration": { credential_type: "fido2-platform", change_type: "create" },
  "/passkey/delete-passkey": { credential_type: "fido2-platform", change_type: "delete" },
};

/** The company directory's update of one person: SCIM's PUT and PATCH. */
const DIRECTORY_USER_PATH = "/scim/v2/Users/:userId";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type DirectoryAccount = NonNullable<Awaited<ReturnType<typeof directoryUserAccount>>>;

/** What the directory's write changed. It writes the email and name every time, changed or not. */
export function profileChanges(before: DirectoryAccount, after: DirectoryAccount): ProfileChange[] {
  const changed: ProfileChange[] = [];
  if (before.email !== after.email) changed.push("email");
  if (before.name !== after.name) changed.push("name");
  if (before.emailVerified !== after.emailVerified) changed.push("email_verified");
  return changed;
}

const methodOf = (ctx: { method?: string; request?: Request | undefined }) =>
  (ctx.method ?? ctx.request?.method ?? "").toUpperCase();

export function webhookSources(webhooks: WebhookEvents, database: Executor): BetterAuthPlugin {
  // The account before the directory's update, until the after hook compares.
  const directoryUpdates = new WeakMap<object, { scimUserId: string; account: DirectoryAccount }>();

  const after = (
    paths: readonly string[],
    emit: (ctx: GenericEndpointContext, returned: unknown) => void,
  ) => ({
    matcher: (ctx: { path?: string | undefined }) => paths.includes(ctx.path ?? ""),
    handler: createAuthMiddleware(async (ctx) => {
      const returned = ctx.context.returned;
      if (isAPIError(returned)) return;
      emit(ctx, returned);
    }),
  });

  return {
    id: "webhook-sources",
    hooks: {
      before: [
        {
          matcher: (ctx) =>
            ctx.path === DIRECTORY_USER_PATH && ["PUT", "PATCH"].includes(methodOf(ctx)),
          handler: createAuthMiddleware(async (ctx) => {
            const scimUserId = text(ctx.params?.userId);
            if (!scimUserId || !UUID.test(scimUserId)) return;
            const account = await directoryUserAccount(database, scimUserId);
            if (account) directoryUpdates.set(ctx.context, { scimUserId, account });
          }),
        },
      ],
      after: [
        {
          matcher: (ctx: { context: object }) => directoryUpdates.has(ctx.context),
          handler: createAuthMiddleware(async (ctx) => {
            const update = directoryUpdates.get(ctx.context);
            directoryUpdates.delete(ctx.context);
            if (!update || isAPIError(ctx.context.returned)) return;
            const now = await directoryUserAccount(database, update.scimUserId);
            if (!now) return;
            const changed = profileChanges(update.account, now);
            if (changed.length === 0) return;
            await webhooks.emit("user.updated", {
              user_id: now.userId,
              changed,
              by_directory: true,
              organization_id: now.organizationId,
            });
          }),
        },
        {
          matcher: (ctx: { context: object }) => pendingSignIns.has(ctx.context),
          handler: createAuthMiddleware(async (ctx) => {
            const signIn = pendingSignIns.get(ctx.context);
            pendingSignIns.delete(ctx.context);
            if (!signIn || ctx.context.newSession?.session.id !== signIn.sessionId) return;
            webhooks.emit(
              "user.signed_in",
              (async () => ({
                user_id: signIn.userId,
                auth_methods: signIn.authMethods,
                organization_id: signIn.providerId
                  ? await ssoProviderOrganization(database, signIn.providerId)
                  : undefined,
              }))(),
            );
          }),
        },
        after(Object.keys(CREDENTIAL_PATHS), (ctx) => {
          const credential = ctx.path ? CREDENTIAL_PATHS[ctx.path] : undefined;
          const userId = ctx.context.session?.user.id;
          if (!credential || !userId) return;
          webhooks.emit("user.credential_changed", {
            user_id: userId,
            ...credential,
            initiating_entity: "user",
          });
        }),
        after(["/revoke-sessions"], (ctx) => {
          const userId = ctx.context.session?.user.id;
          if (!userId) return;
          webhooks.emit("user.signed_out_everywhere", {
            user_id: userId,
            initiating_entity: "user",
          });
        }),
        after(["/admin/oauth2/create-client", "/oauth2/register"], (ctx, returned) => {
          const client = returned as Record<string, unknown>;
          const clientId = text(client.client_id);
          if (!clientId) return;
          webhooks.emit("client.created", {
            client_id: clientId,
            kind: clientKind(client),
            origin: ctx.path === "/oauth2/register" ? "registration" : "admins",
            actor_user_id: ctx.context.session?.user.id,
          });
        }),
        after(["/admin/oauth2/update-client", "/oauth2/delete-client"], (ctx) => {
          const clientId = text(bodyOf(ctx).client_id);
          if (!clientId) return;
          webhooks.emit(
            ctx.path === "/oauth2/delete-client" ? "client.deleted" : "client.updated",
            { client_id: clientId, actor_user_id: ctx.context.session?.user.id },
          );
        }),
      ],
    },
  };
}

/** How an account came to be, from the endpoint that made it. */
export function createdVia(ctx: GenericEndpointContext | null): UserCreatedVia {
  const path = ctx?.path ?? "";
  if (path === "/sign-up/email") return "sign_up";
  if (path.startsWith("/scim/")) return "directory";
  if (path.startsWith("/sso/")) return "company";
  if (path.startsWith("/callback/") || path.startsWith("/oauth2/callback/")) return "social";
  return "other";
}

/**
 * An email confirmed through Better Auth (the link, a magic link, a code): it sets
 * `emailVerified` only when it wasn't, so the update says so. Noted before, sent after.
 */
export function emailConfirmations(webhooks: WebhookEvents) {
  const confirming = new WeakSet<object>();
  return {
    before(data: Record<string, unknown>, ctx: GenericEndpointContext | null) {
      if (ctx && data.emailVerified === true) confirming.add(ctx);
    },
    after(user: { id: string; emailVerified?: unknown }, ctx: GenericEndpointContext | null) {
      if (!ctx || !confirming.has(ctx)) return;
      confirming.delete(ctx);
      if (user.emailVerified !== true) return;
      void webhooks.emit("user.updated", { user_id: user.id, changed: ["email_verified"] });
    },
  };
}

/**
 * Two-factor turned on or off by the person (Better Auth sets `twoFactorEnabled`): noted before
 * the update, sent after it, so a failed update sends nothing.
 */
export function twoFactorChanges(webhooks: WebhookEvents) {
  const noted = new WeakMap<object, Map<string, boolean>>();
  return {
    before(data: Record<string, unknown>, ctx: GenericEndpointContext | null) {
      const userId = ctx?.context.session?.user.id;
      if (!ctx || !userId || typeof data.twoFactorEnabled !== "boolean") return;
      const changes = noted.get(ctx) ?? new Map<string, boolean>();
      changes.set(userId, data.twoFactorEnabled);
      noted.set(ctx, changes);
    },
    after(user: { id: string }, ctx: GenericEndpointContext | null) {
      const enabled = ctx ? noted.get(ctx)?.get(user.id) : undefined;
      if (enabled === undefined || !ctx) return;
      noted.get(ctx)?.delete(user.id);
      webhooks.emit("user.credential_changed", {
        user_id: user.id,
        credential_type: "app",
        change_type: enabled ? "create" : "delete",
        initiating_entity: "user",
      });
    },
  };
}

/** Sends once the transaction it's part of has committed: a rolled-back change sends nothing. */
export function afterCommit(emit: () => void): Promise<void> {
  return queueAfterTransactionHook(async () => emit(), { onError: () => undefined });
}

/**
 * A new session is a sign-in, as the activity log counts them: not one that replaces this
 * browser's own session for the same person, nor one made without a request.
 */
type SignIn = {
  sessionId: string;
  userId: string;
  authMethods: string | undefined;
  providerId: string | undefined;
};

// Kept by the request's context until the after hooks: a password sign-in's session is deleted
// again by the two-factor plugin while the code is still to come, and isn't a sign-in.
const pendingSignIns = new WeakMap<object, SignIn>();

export function noteSignIn(
  session: { id: string; userId: string; authMethods?: unknown; ssoProviderId?: unknown },
  ctx: GenericEndpointContext | null,
): void {
  if (!ctx?.path || ctx.context.session?.session.userId === session.userId) return;
  pendingSignIns.set(ctx.context, {
    sessionId: session.id,
    userId: session.userId,
    authMethods: text(session.authMethods),
    providerId: text(session.ssoProviderId),
  });
}
