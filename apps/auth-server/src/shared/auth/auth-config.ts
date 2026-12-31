import "server-only";
import { type ClientMetadataResourceFetch, oauthProvider } from "@better-auth/oauth-provider";
import {
  createAuthAdapter,
  type Executor,
  getLocaleSettings,
  getPlatformClientId,
  getUserSecurityByEmail,
  getWebhookSettings,
  trustedOriginValues,
  twoFactorRequiredDomains,
} from "@repo/db";
import { betterAuth } from "better-auth";
import { nextCookies } from "better-auth/next-js";
import { admin, captcha, genericOAuth, jwt, magicLink, twoFactor } from "better-auth/plugins";
import type { JwtOptions } from "better-auth/plugins/jwt";
import type { OAuthApiConfig, ServerEnv } from "@/shared/config/env";
import {
  accountDeletedTemplate,
  type EmailContent,
  existingAccountTemplate,
  magicLinkTemplate,
  passkeyAddedTemplate,
  resetPasswordTemplate,
  verifyEmailTemplate,
} from "@/shared/email";
import { createLocaleSettings, type LocaleSettingsCache } from "@/shared/i18n/locale-settings";
import { emailLocale, requestedLocale } from "@/shared/i18n/negotiate";
import { turnstileHostnames } from "@/shared/security/turnstile";
import { createWebhookEvents, type WebhookEvents } from "@/shared/webhooks/emitter";
import { createWebhookSettings } from "@/shared/webhooks/settings";
import { securityEventSigning } from "@/shared/webhooks/signing";
import {
  afterCommit,
  createdVia,
  emailConfirmations,
  noteSignIn,
  twoFactorChanges,
  webhookSources,
} from "@/shared/webhooks/sources";
import { SECURITY_PAGES } from "./account-pages";
import { accountPickerGuard, pickerSafeResolver, selectAccountOptions } from "./account-picker";
import { accountPolicy } from "./account-policy";
import {
  type ActivityLog,
  activityRecording,
  createActivityLog,
  recordAccountDeleted,
  recordSessionCreated,
  recordSessionDeleted,
} from "./activity";
import { authMethodClaims, authMethodsOf } from "./auth-methods";
import { AUTH_PAGES } from "./auth-pages";
import { CAPTCHA_ENDPOINTS } from "./captcha";
import { clientMetadataDocuments } from "./client-metadata";
import { clientRegistrationOptions, clientRegistrationPolicy } from "./client-registration";
import {
  AUTH_COOKIE_PREFIX,
  LOGIN_PATH,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
} from "./constants";
import type { DirectoryApi } from "./directory-tokens";
import { createEmailLinks, emailLinkPlugin } from "./email-links";
import { managementApi } from "./management-api";
import { organizationApi } from "./organization-api";
import { PASSKEY_RATE_LIMITS, passkeyPlugins } from "./passkeys";
import { createPlatformClient, type PlatformClient } from "./platform-client";
import { pushedAuthorizationRequests, pushedRequestResolver } from "./pushed-authorization";
import { rememberedAccountPlugins } from "./remembered-accounts";
import { directorySync } from "./scim";
import {
  capTestSessionUpdate,
  SSO_UNUSED_PATHS,
  singleSignOn,
  ssoProviderSessionEnding,
  ssoSessionPolicy,
  ssoStepUp,
} from "./single-sign-on";
import { socialProviderOptions, ssoProviderConfig } from "./social-providers";
import { socialTwoFactorGuard } from "./social-two-factor-guard";
import { tokenExchange } from "./token-exchange";
import { type AddedOrigins, createAddedOrigins } from "./trusted-origins";
import {
  createTwoFactorDomains,
  type TwoFactorDomains,
  twoFactorPolicyOf,
} from "./two-factor-domains";
import { mustSetUpTwoFactor } from "./two-factor-policy";

// Lifetimes, in seconds. Short for anything that's a bearer credential in a URL or a header.
export const LIFETIMES = {
  emailVerification: 60 * 60,
  passwordReset: 15 * 60,
  magicLink: 5 * 60,
  // Also how long the signed authorization query on /login, /two-factor and /consent stays
  // valid (Better Auth uses one setting for both): enough time to sign in, find an
  // authenticator and decide. Codes are single-use and PKCE-bound, and RFC 6749 caps them at
  // 10 minutes.
  authorizationCode: 10 * 60,
  // Tokens' lifetimes are settings: env().tokenLifetimes (ACCESS_TOKEN_LIFETIME, …).
} as const;

export const OIDC_SCOPES = ["openid", "profile", "email", "offline_access"];

/** The row metadata that marks an API as an MCP server (`mcp` in OAUTH_RESOURCES). */
export const MCP_RESOURCE_METADATA = { mcp: true } as const;

/**
 * The plugin's rows for the APIs: each with its own lifetimes, or none (the server's), and
 * marked when it's an MCP server. The plugin can only shorten a token for an API, never
 * lengthen it (env-schema checks that). Written over the stored row on every start, so an
 * option taken out of the setting is gone from the row too.
 */
export function resourceSeeds(oauth: OAuthApiConfig) {
  const mcp = new Set(oauth.mcpResources);
  return oauth.resources.map((identifier) => {
    const { accessToken, refreshToken } = oauth.resourceLifetimes[identifier] ?? {};
    return {
      identifier,
      ...(accessToken === undefined ? {} : { accessTokenTtl: accessToken }),
      ...(refreshToken === undefined ? {} : { refreshTokenTtl: refreshToken }),
      ...(mcp.has(identifier) ? { metadata: { ...MCP_RESOURCE_METADATA } } : {}),
    };
  });
}

/** Every scope a client may ask for: the OpenID Connect ones, then the APIs' (OAUTH_API_SCOPES). */
export function offeredScopes(oauth: OAuthApiConfig): string[] {
  return [...OIDC_SCOPES, ...oauth.apiScopes];
}

export const LOGIN_PAGE = LOGIN_PATH;
export const CONSENT_PAGE = AUTH_PAGES.consent;

/**
 * Who owns the OIDC clients: the admins together, not the admin who happened to create one.
 * The plugin only lets a client's owner rotate or delete it, so without this a second admin
 * couldn't manage a client the first one made.
 */
export const ADMIN_CLIENT_OWNER = "admins";

function isAdmin(user: unknown): boolean {
  return (user as { role?: unknown } | undefined)?.role === "admin";
}

/** What a disabled account is told when it tries to sign in. */
export const DISABLED_ACCOUNT_MESSAGE = "This account is disabled.";

/**
 * The admin plugin's endpoints this server doesn't offer. Impersonation would let an admin
 * act as someone at every app; setting a password or an email would take an account over;
 * accounts are made by signing up and confirming the address. What's left: listing users,
 * disabling and enabling them, ending their sessions, their role, and deleting them.
 */
const DISABLED_ADMIN_PATHS = [
  "/admin/impersonate-user",
  "/admin/stop-impersonating",
  "/admin/set-user-password",
  "/admin/update-user",
  "/admin/create-user",
];

// Tighter than the global limit (100 per minute per IP and path) on everything an attacker
// would hammer: guessing passwords, enumerating accounts, flooding inboxes. Counted in the
// rate_limits table, so every replica shares one count.
const RATE_LIMIT_RULES = {
  "/sign-in/email": { window: 60, max: 5 },
  "/sign-up/email": { window: 60, max: 3 },
  "/request-password-reset": { window: 5 * 60, max: 3 },
  "/reset-password": { window: 5 * 60, max: 5 },
  "/send-verification-email": { window: 5 * 60, max: 3 },
  "/sign-in/magic-link": { window: 5 * 60, max: 3 },
  "/magic-link/verify": { window: 60, max: 10 },
  "/two-factor/*": { window: 60, max: 5 },
  "/change-password": { window: 5 * 60, max: 5 },
  "/delete-user": { window: 5 * 60, max: 5 },
  "/sign-in/social": { window: 60, max: 10 },
  "/callback/*": { window: 60, max: 10 },
  "/oauth2/token": { window: 60, max: 30 },
  "/oauth2/par": { window: 60, max: 30 },
  // A service acting on accounts: its own calls, not a person's, but never a flood.
  "/management/**": { window: 60, max: 60 },
  // A company's directory: a first sync pushes everyone at once, and Okta and Entra ID retry.
  "/scim/v2/**": { window: 60, max: 600 },
  ...PASSKEY_RATE_LIMITS,
};

export type AuthDeps = {
  env: ServerEnv;
  database: Executor;
  /**
   * Must not make the caller wait (see sendEmailInBackground): `email` is still rendering, and
   * is sent after the response.
   */
  sendEmail: (to: string, email: Promise<EmailContent>) => void;
  /** How Client ID Metadata Documents are fetched: the CIMD plugin's Node transport by default. */
  fetchClientMetadata?: ClientMetadataResourceFetch;
  /** DNS TXT lookups, for checking organizations' domains; tests pass a stub. */
  resolveTxt?: (name: string) => Promise<string[][]>;
  /**
   * The origins admins added, trusted beside TRUSTED_ORIGINS. The app passes the one the admin
   * screen clears; by default, a cache of `database`'s.
   */
  addedOrigins?: AddedOrigins;
  /** The app passes the cache the Languages screen clears. */
  localeSettings?: LocaleSettingsCache;
  /** The app passes the cache the Organizations screen clears. */
  platformClient?: PlatformClient;
  twoFactorDomains?: TwoFactorDomains;
  /** Where the activity log's events go; tests pass one they can wait for. */
  activityLog?: ActivityLog;
  /** Where webhook events go; the app passes the one that wakes its sender. */
  webhooks?: WebhookEvents;
};

/** Loopback hosts, as `URL.hostname` writes them. */
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * `http://` redirect URIs are allowed only in development: on this machine (localhost, where a
 * dev server such as Vite's runs) and on the demo hosts (*.localtest.me). Production takes
 * https only.
 */
export function allowInsecureRedirectUri(env: Pick<ServerEnv, "isProduction">) {
  if (env.isProduction) return undefined;
  return (url: URL) =>
    LOOPBACK_HOSTS.has(url.hostname) ||
    url.hostname === "localtest.me" ||
    url.hostname.endsWith(".localtest.me");
}

function localeOf(user: object): string | null {
  return "locale" in user && typeof user.locale === "string" ? user.locale : null;
}

/**
 * Pure: everything it needs is passed in, so tests build the same configuration against a
 * PGlite database. The app uses getAuth() (auth.ts).
 */
export function createAuth({
  env,
  database,
  sendEmail,
  fetchClientMetadata,
  resolveTxt,
  addedOrigins = createAddedOrigins(() => trustedOriginValues(database)),
  localeSettings = createLocaleSettings(() => getLocaleSettings(database), env.locales),
  platformClient = createPlatformClient(() => getPlatformClientId(database)),
  twoFactorDomains = createTwoFactorDomains(() => twoFactorRequiredDomains(database)),
  activityLog = createActivityLog(database),
  webhooks = createWebhookEvents({
    database,
    enabled: createWebhookSettings(() => getWebhookSettings(database)),
  }),
}: AuthDeps) {
  const insecureRedirects = allowInsecureRedirectUri(env);
  const hostnames = turnstileHostnames(env);
  const ssoProviders = ssoProviderConfig(env.social);
  // Who the emails are from: the name, and the logo beside it (never an SVG: emailLogoUrl).
  const brand = { appName: env.appName, logoUrl: env.emailLogoUrl };
  const emailLinks = createEmailLinks(database, env.betterAuthUrl);
  const twoFactorPolicy = () => twoFactorPolicyOf(env.twoFactorRequiredForAdmins, twoFactorDomains);
  // Called inside the email's own promise: a settings read must never delay the response.
  const languageFor = async (account: string | null | undefined, request?: Request) =>
    emailLocale(account, request, await localeSettings.get());

  // The SCIM plugin's server calls, for the organization API's directory token endpoints: filled
  // once auth is built, and used only inside a request.
  const directoryApi: { current?: DirectoryApi } = {};

  const jwtOptions = {
    // The OIDC issuer is the bare public origin, so discovery lives at
    // <origin>/.well-known/openid-configuration.
    jwt: { issuer: env.betterAuthUrl },
    // RS256: OIDC Core 15.1 requires it of providers, and every client library has it.
    jwks: { keyPairConfig: { alg: "RS256", modulusLength: 2048 } },
    disableSettingJwtHeader: true,
  } satisfies JwtOptions;
  const twoFactorChange = twoFactorChanges(webhooks);
  const emailConfirmation = emailConfirmations(webhooks);
  const directory = () => {
    if (!directoryApi.current) throw new Error("directory sync isn't ready");
    return directoryApi.current;
  };

  const auth = betterAuth({
    appName: env.appName,
    baseURL: env.betterAuthUrl,
    secret: env.betterAuthSecret,
    // Read on every request: the deployment's origins, then those admins added (cached).
    trustedOrigins: async () => [...env.trustedOrigins, ...(await addedOrigins.get())],
    database: createAuthAdapter(database),

    user: {
      additionalFields: {
        // Never settable through sign-up or update-user: the seed makes the first admin, and
        // admins change roles on the Users screens (the admin plugin's set-role).
        role: { type: "string", input: false, required: false, defaultValue: "user" },
        // An admin requires two-factor of this person (two-factor-policy.ts).
        twoFactorRequired: {
          type: "boolean",
          input: false,
          required: false,
          defaultValue: false,
        },
        locale: { type: "string", input: false, required: false },
      },
      // Someone deletes their own account on My profile, with their password (account-policy.ts
      // refuses anything else, an admin and an account an organization manages).
      deleteUser: {
        enabled: true,
        afterDelete: async (user, request) => {
          recordAccountDeleted(activityLog, user.id);
          webhooks.emit(
            "user.deleted",
            { user_id: user.id, actor_user_id: user.id },
            { person: { email: user.email, emailVerified: user.emailVerified, name: user.name } },
          );
          sendEmail(
            user.email,
            languageFor(localeOf(user), request).then((locale) =>
              accountDeletedTemplate({ ...brand, locale, bySelf: true }),
            ),
          );
        },
      },
    },

    session: {
      // The company identity provider a session came through (single-sign-on.ts), and how it
      // signed in (auth-methods.ts).
      additionalFields: {
        ssoProviderId: { type: "string", input: false, required: false },
        authMethods: { type: "string", input: false, required: false },
      },
    },
    databaseHooks: {
      session: {
        create: {
          before: async (session, context) => {
            const data = (await ssoSessionPolicy(session, context))?.data ?? session;
            return { data: { ...data, authMethods: authMethodsOf(context, session.userId) } };
          },
          after: async (session, context) => {
            recordSessionCreated(activityLog, database, session, context);
            noteSignIn(session, context);
          },
        },
        update: {
          before: async (data, context) => capTestSessionUpdate(data, context),
        },
        delete: {
          after: async (session, context) => recordSessionDeleted(activityLog, session, context),
        },
      },
      // Reads nothing: it runs inside the sign-up's transaction.
      user: {
        create: {
          before: async (user, context) => ({
            data: { ...user, locale: requestedLocale(context?.request) },
          }),
          after: async (user, context) => {
            await afterCommit(() =>
              webhooks.emit("user.created", { user_id: user.id, via: createdVia(context) }),
            );
          },
        },
        // Two-factor turned on or off, an email confirmed (shared/webhooks/sources.ts).
        update: {
          before: async (data, context) => {
            twoFactorChange.before(data, context);
            emailConfirmation.before(data, context);
          },
          after: async (user, context) => {
            twoFactorChange.after(user, context);
            emailConfirmation.after(user, context);
          },
        },
      },
    },

    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      autoSignIn: false,
      minPasswordLength: PASSWORD_MIN_LENGTH,
      maxPasswordLength: PASSWORD_MAX_LENGTH,
      resetPasswordTokenExpiresIn: LIFETIMES.passwordReset,
      revokeSessionsOnPasswordReset: true,
      onPasswordReset: async ({ user }) => {
        webhooks.emit("user.credential_changed", {
          user_id: user.id,
          credential_type: "password",
          change_type: "update",
          initiating_entity: "user",
        });
      },
      // Sign-up answers an existing address exactly like a new one; the owner gets this
      // instead, so "check your email" is true either way and they learn of the attempt.
      onExistingUserSignUp: async ({ user }, request) => {
        sendEmail(
          user.email,
          languageFor(localeOf(user), request).then((locale) =>
            existingAccountTemplate({
              ...brand,
              locale,
              loginUrl: `${env.betterAuthUrl}${AUTH_PAGES.login}`,
              resetUrl: `${env.betterAuthUrl}${AUTH_PAGES.forgotPassword}`,
            }),
          ),
        );
      },
      sendResetPassword: async ({ user, url }, request) => {
        sendEmail(
          user.email,
          Promise.all([
            languageFor(localeOf(user), request),
            emailLinks.shorten(url, LIFETIMES.passwordReset),
          ]).then(([locale, link]) =>
            resetPasswordTemplate({
              ...brand,
              locale,
              url: link,
              expiresInMinutes: LIFETIMES.passwordReset / 60,
            }),
          ),
        );
      },
    },

    emailVerification: {
      sendOnSignUp: true,
      sendOnSignIn: true,
      autoSignInAfterVerification: true,
      expiresIn: LIFETIMES.emailVerification,
      sendVerificationEmail: async ({ user, url }, request) => {
        sendEmail(
          user.email,
          Promise.all([
            languageFor(localeOf(user), request),
            emailLinks.shorten(url, LIFETIMES.emailVerification),
          ]).then(([locale, link]) =>
            verifyEmailTemplate({
              ...brand,
              locale,
              url: link,
              expiresInMinutes: LIFETIMES.emailVerification / 60,
            }),
          ),
        );
      },
    },

    // Verification, reset and magic-link tokens are stored hashed.
    verification: { storeIdentifier: "hashed" },

    // Google, Microsoft and GitHub, each when it's configured (social-providers.ts).
    socialProviders: socialProviderOptions(env.social),
    // The tokens a provider hands over are kept encrypted with BETTER_AUTH_SECRET.
    account: { encryptOAuthTokens: true },
    // A provider's callback that fails before it knows where to go (a lost or forged state)
    // lands on the login page with ?error=, not on Better Auth's bare error page.
    onAPIError: { errorURL: `${env.betterAuthUrl}${LOGIN_PAGE}` },

    rateLimit: {
      enabled: true,
      storage: "database",
      window: 60,
      max: 100,
      customRules: RATE_LIMIT_RULES,
    },

    // Better Auth's own /token (a JWT for the session) isn't needed: clients use /oauth2/token.
    disabledPaths: [
      "/token",
      // Deleting an account by an emailed link: a mail scanner opening it would delete it.
      "/delete-user/callback",
      ...DISABLED_ADMIN_PATHS,
      ...SSO_UNUSED_PATHS,
    ],

    advanced: {
      database: { generateId: "uuid" },
      cookiePrefix: AUTH_COOKIE_PREFIX,
      useSecureCookies: env.isProduction,
      // Better Auth turns its origin and callback URL checks off under a test runner; ours run
      // with them on, as production does, so the tests see what a browser would.
      disableOriginCheck: false,
      ...(env.cookieDomain
        ? { crossSubDomainCookies: { enabled: true, domain: env.cookieDomain } }
        : {}),
      ipAddress: {
        // Behind the ingress: the client is the rightmost address that isn't a trusted proxy.
        ipAddressHeaders: ["x-forwarded-for"],
        ...(env.trustedProxies.length > 0 ? { trustedProxies: env.trustedProxies } : {}),
      },
    },

    plugins: [
      // The emails' links, shortened (email-links.ts).
      emailLinkPlugin(emailLinks, env.betterAuthUrl),
      magicLink({
        expiresIn: LIFETIMES.magicLink,
        storeToken: "hashed",
        disableSignUp: true,
        // The endpoint answers the same whatever happens here, so nothing is revealed.
        sendMagicLink: async ({ email, url }, context) => {
          const user = await getUserSecurityByEmail(database, email);
          // No account: nothing to sign in to. Two-factor on: a magic link would bypass it,
          // because Better Auth only asks for the second factor after a password.
          if (!user || user.twoFactorEnabled) return;
          sendEmail(
            email,
            Promise.all([
              languageFor(user.locale, context?.request),
              emailLinks.shorten(url, LIFETIMES.magicLink),
            ]).then(([locale, link]) =>
              magicLinkTemplate({
                ...brand,
                locale,
                url: link,
                expiresInMinutes: LIFETIMES.magicLink / 60,
              }),
            ),
          );
        },
      }),

      twoFactor({
        issuer: env.appName,
        backupCodeOptions: { amount: 10, length: 10, storeBackupCodes: "encrypted" },
      }),

      // The Users screens: disabling an account (it can't start a session, by any method, and
      // its sessions end), its role, ending its sessions, deleting it. Only admins, and only
      // the endpoints DISABLED_ADMIN_PATHS leaves.
      admin({
        adminRoles: ["admin"],
        defaultRole: "user",
        bannedUserMessage: DISABLED_ACCOUNT_MESSAGE,
      }),
      // Rules on those endpoints, on turning two-factor off, and on get-session.
      accountPolicy({ database, twoFactor: twoFactorPolicy }),

      // The SSO_* OpenID Connect provider, when it's configured.
      ...(ssoProviders.length > 0 ? [genericOAuth({ config: ssoProviders })] : []),
      // Company identity providers that admins add, over SAML or OpenID Connect.
      singleSignOn({ database, isAdmin, webhooks }),
      ssoStepUp(database),
      ssoProviderSessionEnding({ database, isAdmin, webhooks }),
      ...passkeyPlugins(env, {
        passkeyAdded: (user, name) =>
          sendEmail(
            user.email,
            languageFor(localeOf(user)).then((locale) =>
              passkeyAddedTemplate({
                ...brand,
                locale,
                name,
                settingsUrl: `${env.betterAuthUrl}${SECURITY_PAGES.passkeys}`,
              }),
            ),
          ),
      }),

      // Before oauthProvider(): see the guard.
      socialTwoFactorGuard(LOGIN_PAGE),

      // Before oauthProvider: what it mustn't see with the account picker (account-picker.ts).
      ...accountPickerGuard(env.accountPicker),
      jwt(jwtOptions),
      // Webhooks are Security Event Tokens signed with the same keys (shared/webhooks).
      securityEventSigning(env.betterAuthUrl, jwtOptions),

      oauthProvider({
        loginPage: LOGIN_PAGE,
        consentPage: CONSENT_PAGE,
        // prompt=create (an invitation for someone without an account) opens sign-up.
        signup: { page: AUTH_PAGES.signup },
        ...selectAccountOptions(env.accountPicker),
        // Someone who must have two-factor and hasn't set it up goes to set it up after signing
        // in, before consent or a code: an app never hears of them until it's on. The page
        // continues the flow (/oauth2/continue), which asks again.
        postLogin: {
          page: SECURITY_PAGES.twoFactor,
          shouldRedirect: async ({ user, session }) =>
            mustSetUpTwoFactor(user, await twoFactorPolicy(), session),
          consentReferenceId: () => undefined,
        },
        scopes: offeredScopes(env.oauth),
        // Authorization code (always with PKCE S256) and refresh tokens for apps that sign
        // people in; client credentials for services that call an API as themselves, within
        // the scopes an admin gave the client. No implicit, no device flow.
        grantTypes: ["authorization_code", "client_credentials", "refresh_token"],
        accessTokenExpiresIn: env.tokenLifetimes.accessToken,
        m2mAccessTokenExpiresIn: env.tokenLifetimes.accessToken,
        idTokenExpiresIn: env.tokenLifetimes.idToken,
        refreshTokenExpiresIn: env.tokenLifetimes.refreshToken,
        codeExpiresIn: LIFETIMES.authorizationCode,
        // Dynamic Client Registration, from CLIENT_REGISTRATION (client-registration.ts).
        ...clientRegistrationOptions(env.oauth, database),
        clientRegistrationRequirePKCE: true,
        advertisedMetadata: {
          token_endpoint_auth_methods_supported: [
            "client_secret_basic",
            "client_secret_post",
            "none",
          ],
        },
        // The APIs (RFC 8707). A token asked for with `resource` is a JWT whose `aud` is that
        // API, and only clients an admin linked to the API may ask (enforcePerClientResources).
        // Without `resource`, an access token stays opaque: for /userinfo and introspection.
        // An API can have shorter lifetimes of its own (OAUTH_RESOURCES' access= and refresh=).
        // Its row is written on every start ("overwrite"), so a lifetime taken out of the
        // setting goes back to the server's; a removed URI stays in the database.
        resources: resourceSeeds(env.oauth),
        resourceSeedMode: "overwrite",
        enforcePerClientResources: true,
        resourcePrivileges: ({ user }) => isAdmin(user),
        // Only admins create, update, rotate and delete clients, and they share them.
        clientPrivileges: ({ user }) => isAdmin(user),
        clientReference: ({ user }) => (isAdmin(user) ? ADMIN_CLIENT_OWNER : undefined),
        ...(insecureRedirects ? { allowInsecureRedirectUri: insecureRedirects } : {}),
        // Pushed authorization requests (RFC 9126): a request_uri from /oauth2/par stands in for
        // the parameters, once, for the client that pushed them (pushed-authorization.ts).
        requestUriResolver: pickerSafeResolver(pushedRequestResolver(database), env.accountPicker),
      }),
      // /oauth2/par and its discovery field. After oauthProvider, which it extends.
      pushedAuthorizationRequests(database),
      // Token exchange (RFC 8693), for clients whose policy allows it (token-exchange.ts).
      tokenExchange(),
      // auth_methods and sso_org in ID tokens (auth-methods.ts).
      authMethodClaims(database),
      // MCP clients' Client ID Metadata Documents, from MCP_CLIENT_HOSTS (client-metadata.ts).
      ...clientMetadataDocuments(env.oauth, database, fetchClientMetadata, (client) =>
        webhooks.emit("client.created", {
          client_id: client.clientId,
          kind: client.tokenEndpointAuthMethod === "none" ? "public" : "web",
          origin: "metadata",
        }),
      ),
      // What a dynamically registered client may ask tokens for: the MCP servers.
      clientRegistrationPolicy(env.oauth),
      // The management API, for services that manage accounts (MANAGEMENT_API=true).
      ...(env.oauth.managementResource ? [managementApi({ env, database, sendEmail })] : []),
      // The organization API, for the platform's client (ORGANIZATION_API=true).
      ...(env.oauth.organizationApi
        ? [
            organizationApi({
              env,
              database,
              sendEmail,
              platformClient,
              twoFactorDomains,
              localeSettings,
              webhooks,
              resolveTxt,
              directory: env.scim ? directory : undefined,
            }),
          ]
        : []),
      // Directory sync over SCIM, for organizations' identity providers (SCIM=true).
      ...directorySync({ env, database, sendEmail, localeSettings, webhooks }),

      // More than one account in a browser, with the account picker (remembered-accounts.ts).
      // After the plugins that create sessions; before the activity log, which records switches.
      ...rememberedAccountPlugins(env.accountPicker),

      // The activity log: consent, tokens, revocations and failed sign-ins (activity.ts).
      activityRecording(database, activityLog),
      // Webhook events read from Better Auth's endpoints (shared/webhooks/sources.ts).
      webhookSources(webhooks, database),

      // Cloudflare Turnstile on every endpoint a form posts typed input to (captcha.ts), only
      // when it's configured. A request without a token Cloudflare accepts is refused before
      // the endpoint runs; if Cloudflare can't be reached, it's refused too.
      ...(env.turnstile
        ? [
            captcha({
              provider: "cloudflare-turnstile",
              secretKey: env.turnstile.secretKey,
              endpoints: CAPTCHA_ENDPOINTS,
              ...(hostnames ? { allowedHostnames: hostnames } : {}),
            }),
          ]
        : []),

      // Last: lets server actions that call auth.api set cookies.
      nextCookies(),
    ],
  });
  if (env.scim) directoryApi.current = auth.api;
  return auth;
}

export type Auth = ReturnType<typeof createAuth>;
