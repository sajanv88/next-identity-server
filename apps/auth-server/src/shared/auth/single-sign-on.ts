import type { GenericEndpointContext } from "@better-auth/core";
import { getCurrentAdapter } from "@better-auth/core/context";
import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { sso } from "@better-auth/sso";
import {
  confirmUserEmail,
  type Executor,
  emailInSsoDomains,
  findSsoProviderForEmail,
  revokeUserOAuthTokens,
  sessionsOutsideOrganizationPolicy,
  ssoDomains,
  ssoProviderOrganization,
  ssoProviderSessions,
} from "@repo/db";
import type { BetterAuthPlugin } from "better-auth";
import {
  APIError,
  addOAuthServerContext,
  createAuthEndpoint,
  createAuthMiddleware,
  getOAuthState,
  sessionMiddleware,
} from "better-auth/api";
import * as v from "valibot";
import type { WebhookEvents } from "@/shared/webhooks/emitter";
import { SSO_REQUIRED } from "./auth-errors";
import { parse } from "./service-api";

/** How many providers one admin may add. Anyone else may add none. */
export const MAX_SSO_PROVIDERS = 100;

export const SSO_PROVIDER_FIELDS = {
  name: { type: "string", required: true },
  disabled: { type: "boolean", required: false, defaultValue: false },
  enforced: { type: "boolean", required: false, defaultValue: false },
  allowSignUp: { type: "boolean", required: false, defaultValue: true },
  testUntil: { type: "date", required: false },
  enabledAt: { type: "date", required: false },
  addedFromSetup: { type: "boolean", required: false, defaultValue: false },
} as const;

/** Why a sign-in through a provider was refused: it comes back to the login page as ?error=. */
export const SSO_REFUSALS = {
  disabled: "sso_provider_disabled",
  notProvisioned: "sso_account_not_provisioned",
  outsideDomain: "sso_email_outside_domain",
  adminAccount: "sso_admin_account",
  notFresh: "sso_sign_in_not_fresh",
} as const;

/**
 * The plugin's endpoints this server doesn't use. Admins manage providers on their own screen,
 * because these only let the admin who added a provider change it; and every provider has a
 * callback of its own.
 */
export const SSO_UNUSED_PATHS = [
  "/sso/callback",
  "/sso/providers",
  "/sso/get-provider",
  "/sso/update-provider",
  "/sso/delete-provider",
  "/sso/request-domain-verification",
  "/sso/verify-domain",
];

const SSO_SESSION_PATH = /^\/sso\/(?:callback|saml2\/sp\/acs)\/:providerId$/;

/** Ends a provider's sessions for an admin's screen: turning it off, or deleting it. */
export const END_SSO_SESSIONS_PATH = "/sso/admin/end-sessions";

const EndSessionsSchema = v.object({
  providerId: v.pipe(v.string(), v.regex(/^[a-z0-9][a-z0-9-]{0,62}$/, "must be a provider id")),
});

const PolicySessionsSchema = v.object({ organizationId: v.pipe(v.string(), v.uuid()) });

type ProviderRow = {
  disabled?: boolean;
  allowSignUp?: boolean;
  testUntil?: Date | null;
  domain?: string;
  domainVerified?: boolean;
};

/** Whether the provider speaks for the address: one at a domain it proved, or below one. */
export function providerVouchesFor(provider: ProviderRow, email: string): boolean {
  return (
    provider.domainVerified === true && emailInSsoDomains(email, ssoDomains(provider.domain ?? ""))
  );
}

/**
 * Whether the provider may sign someone in now: when it's on, or while its organization's admin
 * tests it from their setup link (a provider added there starts off).
 */
export function providerSignsIn(provider: ProviderRow, now = new Date()): boolean {
  if (!provider.disabled) return true;
  return provider.testUntil instanceof Date && provider.testUntil > now;
}

/** How far the provider's clock may be from ours when it says when someone signed in. */
const AUTH_TIME_SKEW_SECONDS = 60;

const STEP_UP_CONTEXT = "ssoStepUp";

/**
 * What an app's sign-in asks of a company's provider: a sign-in now (`prompt=login`), one
 * within `max_age` seconds, or both. `askedAt` is when the company's sign-in started;
 * `providerId` the provider it was passed on to, if any.
 */
export type StepUp = { askedAt: number; login: boolean; maxAge?: number; providerId?: string };

export function stepUpFor(query: URLSearchParams, askedAt: number): StepUp | undefined {
  const login = (query.get("prompt") ?? "").split(" ").includes("login");
  const raw = query.get("max_age");
  const maxAge = raw !== null && /^\d{1,9}$/.test(raw) ? Number(raw) : undefined;
  if (!login && maxAge === undefined) return undefined;
  return maxAge === undefined ? { askedAt, login } : { askedAt, login, maxAge };
}

function stepUpOf(value: unknown): StepUp | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { askedAt, login, maxAge, providerId } = value as Record<string, unknown>;
  if (typeof askedAt !== "number" || typeof login !== "boolean") return undefined;
  return {
    askedAt,
    login,
    ...(typeof maxAge === "number" ? { maxAge } : {}),
    ...(typeof providerId === "string" ? { providerId } : {}),
  };
}

/**
 * The provider's `auth_time` meets what was asked. OIDC requires it with `max_age`; for
 * `prompt=login` alone, a provider that leaves it out is taken at its word.
 */
export function signedInRecently(authTime: unknown, stepUp: StepUp, now: number): boolean {
  if (typeof authTime !== "number") return stepUp.maxAge === undefined;
  if (stepUp.login && authTime < stepUp.askedAt - AUTH_TIME_SKEW_SECONDS) return false;
  if (stepUp.maxAge !== undefined && authTime < now - stepUp.maxAge - AUTH_TIME_SKEW_SECONDS) {
    return false;
  }
  return true;
}

const nowSeconds = () => Math.floor(Date.now() / 1000);

/** A sign-in meets the app's step-up only through the provider it was passed on to. */
export function stepUpMet(stepUp: StepUp, providerId: string, authTime: unknown, now: number) {
  return stepUp.providerId === providerId && signedInRecently(authTime, stepUp, now);
}

/**
 * Company identity providers, over SAML 2.0 or OpenID Connect. A provider signs nobody in until
 * its domain is verified, nor while it's disabled, signs in only addresses at its verified
 * domains, never a server admin (whose second factor it would skip), and creates accounts only
 * when it's allowed to. SAML is stricter than the plugin's defaults: timestamps required,
 * two minutes of clock skew, no SHA-1, and only sign-ins this server started.
 */
export function singleSignOn({
  database,
  isAdmin,
  webhooks,
}: {
  database: Executor;
  isAdmin: (user: unknown) => boolean;
  webhooks?: WebhookEvents;
}) {
  return sso({
    providersLimit: (user) => (isAdmin(user) ? MAX_SSO_PROVIDERS : 0),
    domainVerification: { enabled: true },
    saml: {
      allowIdpInitiated: false,
      requireTimestamps: true,
      clockSkew: 2 * 60 * 1000,
      algorithms: { onDeprecated: "reject" },
    },
    schema: { ssoProvider: { additionalFields: SSO_PROVIDER_FIELDS } },

    resolveUser: async (input, { database: adapter }) => {
      const provider = await adapter.findOne<ProviderRow>({
        model: "ssoProvider",
        where: [{ field: "providerId", value: input.providerId }],
      });
      if (!provider || !providerSignsIn(provider)) {
        return { action: "reject", code: SSO_REFUSALS.disabled };
      }
      const email = input.providerUser.email.trim().toLowerCase();
      if (!providerVouchesFor(provider, email)) {
        return { action: "reject", code: SSO_REFUSALS.outsideDomain };
      }
      if (input.protocol === "oidc") {
        const stepUp = stepUpOf((await getOAuthState())?.serverContext?.[STEP_UP_CONTEXT]);
        const authTime = input.verifiedIdTokenClaims.auth_time;
        if (stepUp && !stepUpMet(stepUp, input.providerId, authTime, nowSeconds())) {
          return { action: "reject", code: SSO_REFUSALS.notFresh };
        }
      }
      const account = await adapter.findOne<{ userId: string }>({
        model: "account",
        where: [
          { field: "providerId", value: input.providerId },
          { field: "accountId", value: input.accountKey.accountId },
        ],
      });
      const user = await adapter.findOne<{ role?: string | null }>({
        model: "user",
        where: account
          ? [{ field: "id", value: account.userId }]
          : [{ field: "email", value: email }],
      });
      if (user?.role === "admin") return { action: "reject", code: SSO_REFUSALS.adminAccount };
      return user || provider.allowSignUp !== false
        ? { action: "continue" }
        : { action: "reject", code: SSO_REFUSALS.notProvisioned };
    },

    // The address is the company's when its domain is: proven by DNS, and the provider is the
    // company's. Apps then see a confirmed email.
    provisionUserOnEveryLogin: true,
    provisionUser: async ({ user, provider }) => {
      const verified = (provider as { domainVerified?: boolean }).domainVerified === true;
      if (user.emailVerified || !verified) return;
      if (emailInSsoDomains(user.email, ssoDomains(provider.domain))) {
        await confirmUserEmail(database, user.id);
        void webhooks?.emit("user.updated", { user_id: user.id, changed: ["email_verified"] });
      }
    },
  });
}

async function providerIdOf(
  database: Executor,
  body: Record<string, unknown>,
): Promise<string | undefined> {
  if (typeof body.providerId === "string") return body.providerId;
  const domain =
    typeof body.domain === "string"
      ? body.domain
      : typeof body.email === "string"
        ? body.email.split("@")[1]
        : undefined;
  return domain
    ? (await findSsoProviderForEmail(database, `someone@${domain}`))?.providerId
    : undefined;
}

/**
 * Passes an app's `prompt=login` and `max_age` on to a company's OpenID Connect provider, so
 * asking again reaches the company's sign-in too, and remembers what was asked, for
 * `resolveUser` to check the provider's `auth_time` against. SAML providers can't be asked:
 * the plugin builds their requests without ForceAuthn.
 */
export function ssoStepUp(database: Executor) {
  return {
    id: "sso-step-up",
    hooks: {
      before: [
        {
          matcher: (ctx) =>
            ctx.path === "/sign-in/sso" && typeof ctx.body?.oauth_query === "string",
          handler: createAuthMiddleware(async (ctx) => {
            const body = ctx.body as Record<string, unknown>;
            const query = String(body.oauth_query);
            if (!(await verifyOAuthQueryParams(query, ctx.context.secret))) return;
            const stepUp = stepUpFor(new URLSearchParams(query), nowSeconds());
            if (!stepUp) return;
            // Recorded first, so a sign-in through any provider but the one asked is refused.
            await addOAuthServerContext({ [STEP_UP_CONTEXT]: stepUp });
            if (body.providerType === "saml") return;
            const providerId = await providerIdOf(database, body);
            if (!providerId) return;
            const provider = await ctx.context.adapter.findOne<{ oidcConfig?: unknown }>({
              model: "ssoProvider",
              where: [{ field: "providerId", value: providerId }],
            });
            if (!provider?.oidcConfig) return;
            await addOAuthServerContext({ [STEP_UP_CONTEXT]: { ...stepUp, providerId } });
            return {
              context: {
                body: {
                  ...body,
                  additionalParams: {
                    ...(stepUp.login ? { prompt: "login" } : {}),
                    ...(stepUp.maxAge !== undefined ? { max_age: String(stepUp.maxAge) } : {}),
                  },
                },
              },
            };
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin;
}

/** Every app lost these people's tokens: services hear it as a sign-out everywhere, by policy. */
async function signedOutByPolicy(
  webhooks: WebhookEvents | undefined,
  userIds: readonly string[],
  organizationId: string | undefined,
): Promise<void> {
  if (!webhooks) return;
  await Promise.all(
    userIds.map((userId) =>
      webhooks.emit("user.signed_out_everywhere", {
        user_id: userId,
        initiating_entity: "policy",
        organization_id: organizationId,
      }),
    ),
  );
}

/**
 * Ends every session that came through the provider inside a Better Auth request, so the OAuth
 * plugin's session hook sends back-channel logout to the apps holding their tokens, then
 * revokes those people's apps' tokens. Returns whose sessions they were.
 */
export async function endProviderSessions(
  ctx: GenericEndpointContext,
  database: Executor,
  providerId: string,
  webhooks?: WebhookEvents,
): Promise<string[]> {
  const ended = await ssoProviderSessions(database, providerId);
  for (const { token } of ended) await ctx.context.internalAdapter.deleteSession(token);
  const userIds = [...new Set(ended.map((session) => session.userId))];
  for (const userId of userIds) await revokeUserOAuthTokens(database, userId);
  if (userIds.length > 0) {
    const organizationId = await ssoProviderOrganization(database, providerId);
    await signedOutByPolicy(webhooks, userIds, organizationId ?? undefined);
  }
  return userIds;
}

/**
 * Ends the sessions an organization's policies don't allow any more (once it requires SSO or
 * two-factor, a provider of it is on, or a domain of it is proven), the same way, and those
 * people's apps' tokens. Returns how many people it signed out.
 */
export async function endPolicySessions(
  ctx: GenericEndpointContext,
  database: Executor,
  organizationId: string,
  webhooks?: WebhookEvents,
): Promise<number> {
  const outside = await sessionsOutsideOrganizationPolicy(database, organizationId);
  for (const { token } of outside) await ctx.context.internalAdapter.deleteSession(token);
  const userIds = [...new Set(outside.map((session) => session.userId))];
  for (const userId of userIds) await revokeUserOAuthTokens(database, userId);
  await signedOutByPolicy(webhooks, userIds, organizationId);
  return userIds.length;
}

/**
 * Ending sessions inside a Better Auth request, which only that can do: the admins' endpoint
 * for a provider's, and a server-only one (`auth.api`, never on HTTP) for the sessions an
 * organization's policies don't allow, which the server's own actions call.
 */
export function ssoProviderSessionEnding({
  database,
  isAdmin,
  webhooks,
}: {
  database: Executor;
  webhooks: WebhookEvents;
  isAdmin: (user: unknown) => boolean;
}) {
  return {
    id: "sso-provider-session-ending",
    endpoints: {
      endSsoProviderSessions: createAuthEndpoint(
        END_SSO_SESSIONS_PATH,
        { method: "POST", use: [sessionMiddleware] },
        async (ctx) => {
          if (!isAdmin(ctx.context.session.user)) {
            throw new APIError("FORBIDDEN", { message: "Only an admin may end these sessions." });
          }
          const { providerId } = parse(EndSessionsSchema, ctx.body);
          const userIds = await endProviderSessions(ctx, database, providerId, webhooks);
          return ctx.json({ people: userIds.length });
        },
      ),
      endOrganizationPolicySessions: createAuthEndpoint.serverOnly(
        { method: "POST", body: PolicySessionsSchema },
        async (ctx) => {
          const { organizationId } = ctx.body;
          return ctx.json({
            people: await endPolicySessions(ctx, database, organizationId, webhooks),
          });
        },
      ),
    },
  } satisfies BetterAuthPlugin;
}

/**
 * A session through a provider that's off, so in its organization's test window, ends with the
 * window: the test proves the provider works, and gives nobody a lasting session.
 */
async function testWindowEnd(
  ctx: GenericEndpointContext,
  providerId: string,
  session: Record<string, unknown>,
): Promise<{ expiresAt?: Date }> {
  const adapter = await getCurrentAdapter(ctx.context.adapter);
  const provider = await adapter.findOne<ProviderRow>({
    model: "ssoProvider",
    where: [{ field: "providerId", value: providerId }],
  });
  if (!provider?.disabled || !(provider.testUntil instanceof Date)) return {};
  const expiresAt = session.expiresAt instanceof Date ? session.expiresAt : undefined;
  return !expiresAt || provider.testUntil < expiresAt ? { expiresAt: provider.testUntil } : {};
}

/**
 * A session update never takes a test sign-in's session past its window. Better Auth extends a
 * session on use once it's within a day of its usual end, and a test's always is, so its first
 * use would make it last the usual week. It reads the session being refreshed, which Better
 * Auth puts on the request's context first.
 */
export async function capTestSessionUpdate(
  data: Record<string, unknown>,
  ctx: GenericEndpointContext | null,
) {
  if (!ctx || !(data.expiresAt instanceof Date)) return undefined;
  const current = ctx.context.session?.session as { ssoProviderId?: unknown } | undefined;
  if (typeof current?.ssoProviderId !== "string") return undefined;
  const capped = await testWindowEnd(ctx, current.ssoProviderId, data);
  return capped.expiresAt ? { data: { ...data, ...capped } } : undefined;
}

/**
 * Every new session: one that came through a provider records which, for the two-factor policy
 * and for ending its sessions; any other is refused for someone at an enforced provider's
 * domain, admins excepted, so an IdP outage can't lock out the people who'd fix it. It runs
 * after the password or code was checked, so it tells nothing to someone without them. It
 * reads through the request's own transaction: a session is often created inside one.
 */
export async function ssoSessionPolicy(
  session: { userId: string } & Record<string, unknown>,
  ctx: GenericEndpointContext | null,
) {
  const providerId = SSO_SESSION_PATH.test(ctx?.path ?? "") ? ctx?.params?.providerId : undefined;
  if (typeof providerId === "string" && ctx) {
    return {
      data: {
        ...session,
        ssoProviderId: providerId,
        ...(await testWindowEnd(ctx, providerId, session)),
      },
    };
  }
  if (!ctx) return undefined;

  const user = await ctx.context.internalAdapter.findUserById(session.userId);
  if (!user || (user as { role?: unknown }).role === "admin") return undefined;
  const adapter = await getCurrentAdapter(ctx.context.adapter);
  const providers = await adapter.findMany<{ name: string; domain: string }>({
    model: "ssoProvider",
    where: [
      { field: "enforced", value: true },
      { field: "disabled", value: false },
      { field: "domainVerified", value: true },
    ],
  });
  const provider = providers.find((row) => emailInSsoDomains(user.email, ssoDomains(row.domain)));
  if (provider) {
    throw new APIError("FORBIDDEN", {
      code: SSO_REQUIRED,
      message: `${provider.name} signs you in: use single sign-on.`,
    });
  }
  return undefined;
}
