import type { GenericEndpointContext } from "@better-auth/core";
import { getCurrentAdapter } from "@better-auth/core/context";
import { sso } from "@better-auth/sso";
import { confirmUserEmail, type Executor, emailInSsoDomains, ssoDomains } from "@repo/db";
import { APIError } from "better-auth/api";
import { SSO_REQUIRED } from "./auth-errors";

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

type ProviderRow = { disabled?: boolean; allowSignUp?: boolean; testUntil?: Date | null };

/**
 * Whether the provider may sign someone in now: when it's on, or while its organization's admin
 * tests it from their setup link (a provider added there starts off).
 */
export function providerSignsIn(provider: ProviderRow, now = new Date()): boolean {
  if (!provider.disabled) return true;
  return provider.testUntil instanceof Date && provider.testUntil > now;
}

/**
 * Company identity providers, over SAML 2.0 or OpenID Connect, added by admins only. A provider
 * signs nobody in until its domain is verified, nor while it's disabled, and creates accounts
 * only when it's allowed to. SAML is stricter than the plugin's defaults: timestamps required,
 * two minutes of clock skew, no SHA-1, and only sign-ins this server started.
 */
export function singleSignOn({
  database,
  isAdmin,
}: {
  database: Executor;
  isAdmin: (user: unknown) => boolean;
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
      if (provider.allowSignUp !== false) return { action: "continue" };
      const account = await adapter.findOne({
        model: "account",
        where: [
          { field: "providerId", value: input.providerId },
          { field: "accountId", value: input.accountKey.accountId },
        ],
      });
      const user =
        account ??
        (await adapter.findOne({
          model: "user",
          where: [{ field: "email", value: input.providerUser.email.toLowerCase() }],
        }));
      return user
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
      }
    },
  });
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
  if (typeof providerId === "string") return { data: { ...session, ssoProviderId: providerId } };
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
