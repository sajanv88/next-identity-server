import { isIP } from "node:net";
import * as v from "valibot";
import { hasLocale, type LocaleSettings, SHIPPED_LOCALES } from "@/shared/i18n/locales";
import { DEFAULT_APP_NAME } from "./app";
import {
  isServiceOnlyScope,
  MANAGEMENT_SCOPES,
  managementResource,
  ORGANIZATION_DIRECTORY_SCOPE,
  ORGANIZATION_SCOPES,
} from "./management";

// Runtime configuration, parsed once at the edge (see env.ts). Values come from the chart's
// ConfigMap and the existing Secret in Kubernetes, and from the repo root .env locally.
// NEXT_PUBLIC_* values are build-time constants and don't belong here.

// Better Auth's built-in fallback secret, and the placeholder people paste from docs.
const KNOWN_WEAK_SECRETS = new Set(["better-auth-secret-12345678901234567890", "changeme"]);

const emptyToUndefined = (value: unknown) =>
  typeof value === "string" && value.trim() === "" ? undefined : value;

/** A trimmed string, or undefined when it's missing or empty. */
const optionalText = v.optional(
  v.pipe(
    v.unknown(),
    v.transform(emptyToUndefined),
    v.optional(v.pipe(v.string(), v.trim(), v.minLength(1))),
  ),
);

const commaList = (value: string) =>
  value
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);

/** An http(s) origin: scheme, host and optional port. No path, query, credentials or wildcard. */
export const OriginSchema = v.pipe(
  v.string(),
  v.trim(),
  v.check((value) => {
    if (value.includes("*")) return false;
    try {
      const url = new URL(value);
      return (
        (url.protocol === "https:" || url.protocol === "http:") &&
        url.origin === value.replace(/\/$/, "")
      );
    } catch {
      return false;
    }
  }, "must be an origin such as https://app.example.com: no path, no wildcard"),
  v.transform((value) => new URL(value).origin),
);

const ProxySchema = v.pipe(
  v.string(),
  v.check((value) => {
    const [address = "", prefix, ...rest] = value.split("/");
    const family = isIP(address);
    if (family === 0 || rest.length > 0) return false;
    if (prefix === undefined) return true;
    if (!/^\d{1,3}$/.test(prefix)) return false;
    return Number(prefix) <= (family === 4 ? 32 : 128);
  }, "must be an IP address or CIDR range, such as 10.0.0.0/8"),
);

const CookieDomainSchema = v.pipe(
  v.string(),
  v.trim(),
  v.toLowerCase(),
  v.regex(
    /^\.?(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/,
    "must be a domain such as .example.com",
  ),
);

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const UNITS: Record<string, number> = { s: 1, m: MINUTE, h: HOUR, d: DAY };

/** A duration as `90` or `90s` (seconds), `15m`, `8h` or `30d`: its seconds, or undefined. */
export function durationSeconds(value: string): number | undefined {
  const match = /^(\d{1,9})([smhd])?$/.exec(value.trim());
  if (!match) return undefined;
  return Number(match[1]) * (UNITS[match[2] ?? "s"] ?? 1);
}

/** How a bound reads in a message: whole days, hours or minutes where it can. */
function spoken(seconds: number): string {
  for (const [unit, size] of [
    ["day", DAY],
    ["hour", HOUR],
    ["minute", MINUTE],
  ] as const) {
    if (seconds % size === 0) {
      const count = seconds / size;
      return `${count} ${unit}${count === 1 ? "" : "s"}`;
    }
  }
  return `${seconds} seconds`;
}

/** The management API's tokens, unless MANAGEMENT_TOKEN_LIFETIME says otherwise. */
const DEFAULT_MANAGEMENT_TOKEN_SECONDS = 5 * MINUTE;

/** The bounds of each token lifetime, in seconds, and the default. */
export const TOKEN_LIFETIME_BOUNDS = {
  accessToken: { min: MINUTE, max: DAY, fallback: "10m" },
  idToken: { min: MINUTE, max: DAY, fallback: "10m" },
  refreshToken: { min: HOUR, max: 365 * DAY, fallback: "30d" },
} as const;

type Bounds = { min: number; max: number };

const inBounds = (seconds: number | undefined, { min, max }: Bounds) =>
  seconds !== undefined && seconds >= min && seconds <= max;

const boundsMessage = ({ min, max }: Bounds, example: string) =>
  `must be a duration between ${spoken(min)} and ${spoken(max)}, such as ${example}`;

/** A token lifetime setting: a duration within its bounds, or the default when it's empty. */
function lifetime(bounds: Bounds & { fallback: string }) {
  return v.optional(
    v.pipe(
      v.unknown(),
      v.transform(emptyToUndefined),
      v.optional(
        v.pipe(
          v.string(),
          v.check(
            (value) => inBounds(durationSeconds(value), bounds),
            boundsMessage(bounds, bounds.fallback),
          ),
          v.transform((value) => durationSeconds(value) ?? 0),
        ),
        bounds.fallback,
      ),
    ),
    bounds.fallback,
  );
}

/**
 * A protected resource's identifier (RFC 8707 2): an absolute http(s) URI, no fragment, no
 * query, no credentials. Kept exactly as written: it's the `aud` the API checks.
 */
const ResourceSchema = v.pipe(
  v.string(),
  v.check((value) => {
    if (!URL.canParse(value) || value.includes("#") || value.includes("?")) return false;
    const url = new URL(value);
    return (
      (url.protocol === "https:" || url.protocol === "http:") &&
      url.username === "" &&
      url.password === ""
    );
  }, "must be absolute URIs such as https://api.example.com, without ? or #"),
);

/** One API's own lifetimes, shorter than the server's: `access=5m`, `refresh=8h`. */
export type ResourceLifetimes = { accessToken?: number; refreshToken?: number };

/**
 * A configured API: its own lifetimes, and whether it's an MCP server (`mcp`): the API that
 * MCP clients, which register themselves, may get tokens for (and only through consent).
 */
export type ResourceConfig = { identifier: string; lifetimes: ResourceLifetimes; mcp: boolean };

type ResourceOptions = Omit<ResourceConfig, "identifier">;

const LIFETIME_OPTION = /^(access|refresh)=(.+)$/;

/** The words after an entry's URI: `access=5m`, `refresh=8h` and `mcp`, each once at most. */
function resourceOptions(options: string[]): ResourceOptions | undefined {
  const parsed: ResourceOptions = { lifetimes: {}, mcp: false };
  for (const option of options) {
    if (option === "mcp") {
      if (parsed.mcp) return undefined;
      parsed.mcp = true;
      continue;
    }
    const match = LIFETIME_OPTION.exec(option);
    const seconds = match?.[2] === undefined ? undefined : durationSeconds(match[2]);
    if (!match || seconds === undefined) return undefined;
    const key = match[1] === "access" ? "accessToken" : "refreshToken";
    if (parsed.lifetimes[key] !== undefined) return undefined;
    parsed.lifetimes[key] = seconds;
  }
  return parsed;
}

const words = (entry: string) => entry.trim().split(/\s+/);

/**
 * An OAUTH_RESOURCES entry: the identifier, then optionally, after a space, its own lifetimes
 * and whether it's an MCP server: `https://mcp.example.com/mcp mcp access=5m refresh=8h`.
 */
const ResourceEntrySchema = v.pipe(
  v.string(),
  v.check(
    (entry) => v.is(ResourceSchema, words(entry)[0]),
    "must be absolute URIs such as https://api.example.com, without ? or #",
  ),
  v.check(
    (entry) => resourceOptions(words(entry).slice(1)) !== undefined,
    "takes its options after a space, once each: access=5m, refresh=8h or mcp",
  ),
  v.check(
    (entry) => {
      const { accessToken, refreshToken } = resourceOptions(words(entry).slice(1))?.lifetimes ?? {};
      return (
        (accessToken === undefined || inBounds(accessToken, TOKEN_LIFETIME_BOUNDS.accessToken)) &&
        (refreshToken === undefined || inBounds(refreshToken, TOKEN_LIFETIME_BOUNDS.refreshToken))
      );
    },
    `has an access lifetime between ${spoken(MINUTE)} and ${spoken(DAY)}, and a refresh lifetime between ${spoken(HOUR)} and ${spoken(365 * DAY)}`,
  ),
  v.transform((entry): ResourceConfig => {
    const [identifier = "", ...options] = words(entry);
    return { identifier, ...(resourceOptions(options) ?? { lifetimes: {}, mcp: false }) };
  }),
);

/**
 * Which hosts' Client ID Metadata Documents MCP clients may sign in with: none (CIMD off),
 * any public host, or these hosts (`claude.ai`) and subdomain patterns (`*.example.com`).
 */
export type McpClientHosts =
  | { allowed: "none" }
  | { allowed: "any" }
  | { allowed: "hosts"; hosts: readonly string[] };

const HOSTNAME = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

const McpClientHostsSchema = v.pipe(
  v.string(),
  v.transform(commaList),
  v.transform((items) => items.map((item) => item.toLowerCase())),
  v.check(
    (items) => items.length <= 1 || !items.includes("*"),
    "must be * alone, or a list of hosts",
  ),
  v.check(
    (items) => items.every((item) => item === "*" || HOSTNAME.test(item.replace(/^\*\./, ""))),
    "must be *, or hosts such as claude.ai and *.example.com, comma separated",
  ),
  v.transform((items): McpClientHosts => {
    if (items.length === 0) return { allowed: "none" };
    if (items[0] === "*") return { allowed: "any" };
    return { allowed: "hosts", hosts: items };
  }),
);

/** Whether a metadata document's host is one MCP_CLIENT_HOSTS lets clients sign in from. */
export function mcpClientHostAllowed(policy: McpClientHosts, hostname: string): boolean {
  if (policy.allowed === "none") return false;
  if (policy.allowed === "any") return true;
  const host = hostname.toLowerCase();
  return policy.hosts.some((pattern) =>
    pattern.startsWith("*.") ? host.endsWith(pattern.slice(1)) : host === pattern,
  );
}

/**
 * Dynamic Client Registration (RFC 7591) at /oauth2/register: off; only with an initial access
 * token an admin created ("token"); or open to anyone, as Claude and Cursor register today.
 */
export const CLIENT_REGISTRATION_MODES = ["off", "token", "open"] as const;

export type ClientRegistrationMode = (typeof CLIENT_REGISTRATION_MODES)[number];

/** The OpenID Connect scopes the server always offers; an API scope can't reuse one. */
const OIDC_SCOPE_NAMES = new Set(["openid", "profile", "email", "offline_access"]);

const ApiScopeSchema = v.pipe(
  v.string(),
  v.regex(/^[a-z][a-z0-9_.:-]{0,63}$/, "must be lowercase scope names such as crm or crm:read"),
  v.check((value) => !OIDC_SCOPE_NAMES.has(value), "must not repeat an OpenID Connect scope"),
);

/** Scope names, separated by commas or spaces. */
const scopeList = (value: string) => value.split(/[\s,]+/).filter((item) => item.length > 0);

/** Whether a URL's path is an SVG file, which Gmail and Outlook don't show in an email. */
export function isSvgUrl(url: string): boolean {
  // The cross-field checks run on values the field checks may have refused already.
  return URL.canParse(url) && new URL(url).pathname.toLowerCase().endsWith(".svg");
}

/** A full http(s) URL without credentials, or undefined when it's missing or empty. */
function publicUrl(example: string) {
  return v.optional(
    v.pipe(
      v.unknown(),
      v.transform(emptyToUndefined),
      v.optional(
        v.pipe(
          v.string(),
          v.trim(),
          v.check((value) => {
            if (!URL.canParse(value)) return false;
            const url = new URL(value);
            return (
              (url.protocol === "https:" || url.protocol === "http:") &&
              url.username === "" &&
              url.password === ""
            );
          }, `must be a full http(s) URL, such as ${example}`),
        ),
      ),
    ),
  );
}

const RawEnvSchema = v.object({
  NODE_ENV: v.optional(v.picklist(["development", "production", "test"]), "production"),
  DATABASE_URL: v.pipe(
    v.string(),
    v.regex(/^postgres(?:ql)?:\/\//, "must be a postgres:// connection URL"),
  ),
  BETTER_AUTH_SECRET: v.pipe(
    v.string(),
    v.minLength(32, "must be at least 32 characters (openssl rand -base64 32)"),
    v.check((value) => !KNOWN_WEAK_SECRETS.has(value), "must not be a published default"),
    v.check((value) => new Set(value).size >= 8, "must be random, not a repeated pattern"),
  ),
  BETTER_AUTH_URL: OriginSchema,
  COOKIE_DOMAIN: v.optional(
    v.pipe(v.unknown(), v.transform(emptyToUndefined), v.optional(CookieDomainSchema)),
  ),
  TRUSTED_ORIGINS: v.optional(
    v.pipe(v.string(), v.transform(commaList), v.array(OriginSchema)),
    "",
  ),
  TRUSTED_PROXIES: v.optional(v.pipe(v.string(), v.transform(commaList), v.array(ProxySchema)), ""),
  EMAIL_PROVIDER: v.optional(v.picklist(["console", "smtp"]), "console"),
  EMAIL_FROM: v.pipe(
    v.string(),
    v.trim(),
    v.regex(
      /@[^@\s>]+\.[^@\s>]+>?$/,
      "must be an address, optionally with a name: Auth <no-reply@example.com>",
    ),
  ),
  SMTP_HOST: v.optional(
    v.pipe(
      v.unknown(),
      v.transform(emptyToUndefined),
      v.optional(v.pipe(v.string(), v.trim(), v.minLength(1))),
    ),
  ),
  SMTP_PORT: v.optional(
    v.pipe(
      v.string(),
      v.transform(Number),
      v.integer("must be a port number"),
      v.minValue(1),
      v.maxValue(65535),
    ),
    "587",
  ),
  SMTP_USER: v.optional(v.pipe(v.unknown(), v.transform(emptyToUndefined), v.optional(v.string()))),
  SMTP_PASSWORD: v.optional(
    v.pipe(v.unknown(), v.transform(emptyToUndefined), v.optional(v.string())),
  ),
  // Cloudflare Turnstile on the forms and the auth endpoints behind them. Off unless both are
  // set: the site key is public (the ConfigMap), the secret key is a secret (the Secret).
  TURNSTILE_SITE_KEY: optionalText,
  TURNSTILE_SECRET_KEY: optionalText,
  // Sign-in with another account. Each provider is on when its client ID (the ConfigMap) and
  // secret (the Secret) are both set, and off when neither is.
  GOOGLE_CLIENT_ID: optionalText,
  GOOGLE_CLIENT_SECRET: optionalText,
  GITHUB_CLIENT_ID: optionalText,
  GITHUB_CLIENT_SECRET: optionalText,
  MICROSOFT_CLIENT_ID: optionalText,
  MICROSOFT_CLIENT_SECRET: optionalText,
  // "common" (work and personal accounts), "organizations", "consumers", or one tenant's ID.
  MICROSOFT_TENANT_ID: v.optional(
    v.pipe(
      v.unknown(),
      v.transform(emptyToUndefined),
      v.optional(
        v.pipe(v.string(), v.trim(), v.regex(/^[A-Za-z0-9.-]+$/, "must be a tenant ID or name")),
      ),
    ),
  ),
  // Any OpenID Connect provider (Okta, Keycloak, Auth0, Entra ID…), found from its discovery
  // document. SSO_NAME is what the button says: "Continue with <SSO_NAME>".
  SSO_NAME: optionalText,
  SSO_DISCOVERY_URL: v.optional(
    v.pipe(
      v.unknown(),
      v.transform(emptyToUndefined),
      v.optional(v.pipe(v.string(), v.trim(), v.url("must be a URL"))),
    ),
  ),
  SSO_CLIENT_ID: optionalText,
  SSO_CLIENT_SECRET: optionalText,
  // The APIs this server issues access tokens for (RFC 8707 resource indicators), comma
  // separated. A token asked for with resource=<one of them> is a JWT whose `aud` is that API.
  // An entry can make that API's tokens last less than the server's: `<uri> access=5m
  // refresh=8h`.
  OAUTH_RESOURCES: v.optional(
    v.pipe(v.string(), v.transform(commaList), v.array(ResourceEntrySchema)),
    "",
  ),
  // MCP clients that sign in with a Client ID Metadata Document (an https URL as client_id):
  // empty for none, * for any public host, or the hosts allowed (claude.ai, *.example.com).
  MCP_CLIENT_HOSTS: v.optional(McpClientHostsSchema, ""),
  // MCP clients that register themselves (Dynamic Client Registration), as Cursor does: off
  // (the default), token (with an initial access token from /admin/clients) or open.
  CLIENT_REGISTRATION: v.optional(
    v.pipe(
      v.unknown(),
      v.transform(emptyToUndefined),
      v.optional(v.picklist(CLIENT_REGISTRATION_MODES, 'must be "off", "token" or "open"'), "off"),
    ),
  ),
  // The management API (shared/auth/management-api.ts): "true" serves it, for services that
  // manage accounts with their own token. Off by default.
  MANAGEMENT_API: v.optional(
    v.pipe(
      v.unknown(),
      v.transform(emptyToUndefined),
      v.optional(v.picklist(["true", "false"], 'must be "true" or "false"'), "false"),
      v.transform((value) => value === "true"),
    ),
  ),
  // The organization API (shared/auth/organization-api.ts): "true" serves it, on the management
  // API, for the platform's own client, which an admin chooses on /admin/organizations. Off by
  // default.
  ORGANIZATION_API: v.optional(
    v.pipe(
      v.unknown(),
      v.transform(emptyToUndefined),
      v.optional(v.picklist(["true", "false"], 'must be "true" or "false"'), "false"),
      v.transform((value) => value === "true"),
    ),
  ),
  // How long the management API's tokens last: short, since they act on accounts. Empty for
  // the default, five minutes (or ACCESS_TOKEN_LIFETIME, when that's shorter).
  MANAGEMENT_TOKEN_LIFETIME: v.optional(
    v.pipe(
      v.unknown(),
      v.transform(emptyToUndefined),
      v.optional(
        v.pipe(
          v.string(),
          v.check(
            (value) => inBounds(durationSeconds(value), TOKEN_LIFETIME_BOUNDS.accessToken),
            boundsMessage(TOKEN_LIFETIME_BOUNDS.accessToken, "5m"),
          ),
          v.transform((value) => durationSeconds(value) ?? 0),
        ),
      ),
    ),
  ),
  // Scopes for those APIs (crm, booking…), offered beside the OpenID Connect ones.
  OAUTH_API_SCOPES: v.optional(
    v.pipe(v.string(), v.transform(scopeList), v.array(ApiScopeSchema)),
    "",
  ),
  // How long tokens last: a duration such as 90s, 15m, 8h or 30d. Access tokens (a service's
  // too) and ID tokens 1 minute to 24 hours, 10 minutes by default; refresh tokens 1 hour to
  // 365 days, 30 days by default, and longer than access tokens.
  ACCESS_TOKEN_LIFETIME: lifetime(TOKEN_LIFETIME_BOUNDS.accessToken),
  ID_TOKEN_LIFETIME: lifetime(TOKEN_LIFETIME_BOUNDS.idToken),
  REFRESH_TOKEN_LIFETIME: lifetime(TOKEN_LIFETIME_BOUNDS.refreshToken),
  // Every admin must have two-factor on: an admin without it is sent to set it up before
  // anything else, including an app's sign-in. "true" or "false" (the default).
  TWO_FACTOR_REQUIRED_FOR_ADMINS: v.optional(
    v.pipe(
      v.unknown(),
      v.transform(emptyToUndefined),
      v.optional(v.picklist(["true", "false"], 'must be "true" or "false"'), "false"),
      v.transform((value) => value === "true"),
    ),
  ),
  // Passkeys (shared/auth/passkeys.ts): "true" turns on signing in with one and adding them on
  // My profile. Off by default.
  PASSKEYS: v.optional(
    v.pipe(
      v.unknown(),
      v.transform(emptyToUndefined),
      v.optional(v.picklist(["true", "false"], 'must be "true" or "false"'), "false"),
      v.transform((value) => value === "true"),
    ),
  ),
  // The account picker (shared/auth/account-picker.ts): "true" answers an app's
  // prompt=select_account. Off by default.
  ACCOUNT_PICKER: v.optional(
    v.pipe(
      v.unknown(),
      v.transform(emptyToUndefined),
      v.optional(v.picklist(["true", "false"], 'must be "true" or "false"'), "false"),
      v.transform((value) => value === "true"),
    ),
  ),
  // How many days the activity log keeps events (shared/auth/activity.ts): 1 to 365, 90 by
  // default.
  ACTIVITY_RETENTION_DAYS: v.optional(
    v.pipe(
      v.unknown(),
      v.transform(emptyToUndefined),
      v.optional(v.string(), "90"),
      v.transform(Number),
      v.integer("must be a whole number of days"),
      v.minValue(1),
      v.maxValue(365),
    ),
  ),
  // The domain passkeys are bound to. Empty for the auth server's own host. It can't change once
  // people have passkeys: every one of them stops working.
  PASSKEY_RP_ID: v.optional(
    v.pipe(
      v.unknown(),
      v.transform(emptyToUndefined),
      v.optional(
        v.pipe(
          v.string(),
          v.toLowerCase(),
          v.check(
            (value) => value === "localhost" || HOSTNAME.test(value),
            "must be a bare hostname: no scheme, port or path",
          ),
        ),
      ),
    ),
  ),
  // Directory sync (shared/auth/scim.ts): "true" serves SCIM 2.0 for organizations' identity
  // providers. Needs the organization API. Off by default.
  SCIM: v.optional(
    v.pipe(
      v.unknown(),
      v.transform(emptyToUndefined),
      v.optional(v.picklist(["true", "false"], 'must be "true" or "false"'), "false"),
      v.transform((value) => value === "true"),
    ),
  ),
  // Keys the stored digests of SCIM tokens. Apart from BETTER_AUTH_SECRET, so rotating that one
  // leaves every company's directory connected.
  SCIM_TOKEN_SECRET: v.optional(
    v.pipe(
      v.unknown(),
      v.transform(emptyToUndefined),
      v.optional(
        v.pipe(
          v.string(),
          v.minLength(32, "must be at least 32 characters (openssl rand -base64 32)"),
          v.check((value) => new Set(value).size >= 8, "must be random, not a repeated pattern"),
        ),
      ),
    ),
  ),
  // English only by default. The Languages screen's choice wins over these.
  LOCALES: v.optional(
    v.pipe(
      v.string(),
      v.transform(commaList),
      v.array(
        v.pipe(
          v.string(),
          v.check(
            hasLocale,
            `must be one of the languages it ships: ${SHIPPED_LOCALES.join(", ")}`,
          ),
        ),
      ),
      v.minLength(1, "must name at least one language"),
    ),
    "en",
  ),
  DEFAULT_LOCALE: v.optional(
    v.pipe(v.unknown(), v.transform(emptyToUndefined), v.optional(v.pipe(v.string(), v.trim()))),
  ),
  // The product's name on the pages, in titles, in emails and in authenticator apps. No line
  // breaks or other control characters: it goes into email subjects.
  APP_NAME: v.optional(
    v.pipe(
      v.unknown(),
      v.transform(emptyToUndefined),
      v.optional(
        v.pipe(
          v.string(),
          v.trim(),
          v.maxLength(50, "must be at most 50 characters"),
          v.regex(/^[^\p{Cc}]+$/u, "must be one line, without control characters"),
        ),
      ),
    ),
  ),
  // The logo in place of the shield, on every page: an image anywhere (its origin is
  // added to the CSP's img-src). A square image looks best.
  LOGO_URL: publicUrl("https://cdn.example.com/logo.svg"),
  // The logo in the emails, when LOGO_URL is an SVG: Gmail and Outlook don't show SVG images.
  // A PNG, JPEG or GIF.
  EMAIL_LOGO_URL: publicUrl("https://cdn.example.com/logo.png"),
  // Your privacy policy and terms of service, linked under the sign-in and sign-up forms. Each
  // is shown only when it's set.
  PRIVACY_POLICY_URL: publicUrl("https://example.com/privacy"),
  TERMS_OF_SERVICE_URL: publicUrl("https://example.com/terms"),
});

type RawEnv = v.InferOutput<typeof RawEnvSchema>;

export type TurnstileConfig = { siteKey: string; secretKey: string };

export type OAuthClientConfig = { clientId: string; clientSecret: string };

/** The sign-in providers that are configured. A missing key is a provider that's off. */
export type SocialConfig = {
  google?: OAuthClientConfig;
  github?: OAuthClientConfig;
  microsoft?: OAuthClientConfig & { tenantId: string };
  sso?: OAuthClientConfig & { name: string; discoveryUrl: string };
};

export type EmailConfig =
  | { provider: "console"; from: string }
  | { provider: "smtp"; from: string; host: string; port: number; user: string; password: string };

/** What apps may ask access tokens for, besides signing in. */
export type OAuthApiConfig = {
  /** RFC 8707 resource identifiers: each a possible `aud` of an access token. */
  resources: string[];
  /** The APIs whose tokens last less than the server's, by identifier. */
  resourceLifetimes: Record<string, ResourceLifetimes>;
  /**
   * The APIs that are MCP servers (`mcp` in OAUTH_RESOURCES): the only ones a client that
   * registered itself (Client ID Metadata Document, dynamic registration) is linked to.
   */
  mcpResources: string[];
  /** API scopes, offered beside openid, profile, email and offline_access. */
  apiScopes: string[];
  /** MCP_CLIENT_HOSTS: where MCP clients' metadata documents may be. */
  mcpClientHosts: McpClientHosts;
  /** CLIENT_REGISTRATION: who may register a client at /oauth2/register. */
  clientRegistration: ClientRegistrationMode;
  /**
   * MANAGEMENT_API: the management API's resource identifier when it's on. It's then in
   * `resources`, and its scopes in `apiScopes`, like any API's.
   */
  managementResource?: string;
  /** ORGANIZATION_API: whether the organization API is served (on the management API). */
  organizationApi: boolean;
};

export type TokenLifetimes = { accessToken: number; idToken: number; refreshToken: number };

export type ServerEnv = {
  nodeEnv: RawEnv["NODE_ENV"];
  isProduction: boolean;
  databaseUrl: string;
  betterAuthSecret: string;
  /** The auth server's public origin, also the OIDC issuer. */
  betterAuthUrl: string;
  /** Parent domain for the shared session cookie; undefined turns cross-subdomain cookies off. */
  cookieDomain: string | undefined;
  trustedOrigins: string[];
  trustedProxies: string[];
  email: EmailConfig;
  /** Cloudflare Turnstile, or undefined when it isn't configured (no widget, no check). */
  turnstile: TurnstileConfig | undefined;
  social: SocialConfig;
  oauth: OAuthApiConfig;
  /** How long tokens last, in seconds (ACCESS_TOKEN_LIFETIME, ID_TOKEN_LIFETIME, …). */
  tokenLifetimes: TokenLifetimes;
  /** TWO_FACTOR_REQUIRED_FOR_ADMINS: every admin must have two-factor on. */
  twoFactorRequiredForAdmins: boolean;
  /** PASSKEYS: on, with the domain passkeys are bound to (PASSKEY_RP_ID, else the host). */
  passkeys: { rpId: string } | undefined;
  /** ACCOUNT_PICKER: apps may ask for the account picker (prompt=select_account). */
  accountPicker: boolean;
  /** SCIM: directory sync is on, with the key for its tokens' digests (SCIM_TOKEN_SECRET). */
  scim: { tokenSecret: string } | undefined;
  /** ACTIVITY_RETENTION_DAYS: how many days the activity log keeps events. */
  activityRetentionDays: number;
  /** The product's name: APP_NAME, or "Next-Identity Server". */
  appName: string;
  locales: LocaleSettings;
  /** The sign-in pages' logo, or undefined for the default shield. */
  logoUrl: string | undefined;
  /**
   * The emails' logo: EMAIL_LOGO_URL, else LOGO_URL unless it's an SVG, else none (the emails
   * show the name alone).
   */
  emailLogoUrl: string | undefined;
  /** Linked under the sign-in and sign-up forms, each only when it's set. */
  legal: LegalLinks;
};

export type LegalLinks = {
  privacyPolicyUrl: string | undefined;
  termsOfServiceUrl: string | undefined;
};

const CLIENT_PAIRS = [
  ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"],
  ["GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET"],
  ["MICROSOFT_CLIENT_ID", "MICROSOFT_CLIENT_SECRET"],
] as const;

const SSO_KEYS = ["SSO_NAME", "SSO_DISCOVERY_URL", "SSO_CLIENT_ID", "SSO_CLIENT_SECRET"] as const;

function client(id: string | undefined, secret: string | undefined) {
  return id && secret ? { clientId: id, clientSecret: secret } : undefined;
}

function socialConfig(env: RawEnv): SocialConfig {
  const google = client(env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET);
  const github = client(env.GITHUB_CLIENT_ID, env.GITHUB_CLIENT_SECRET);
  const microsoft = client(env.MICROSOFT_CLIENT_ID, env.MICROSOFT_CLIENT_SECRET);
  const sso = client(env.SSO_CLIENT_ID, env.SSO_CLIENT_SECRET);
  return {
    ...(google ? { google } : {}),
    ...(github ? { github } : {}),
    ...(microsoft
      ? { microsoft: { ...microsoft, tenantId: env.MICROSOFT_TENANT_ID ?? "common" } }
      : {}),
    ...(sso && env.SSO_NAME && env.SSO_DISCOVERY_URL
      ? { sso: { ...sso, name: env.SSO_NAME, discoveryUrl: env.SSO_DISCOVERY_URL } }
      : {}),
  };
}

function localeSettingsFrom(codes: string[], defaultCode: string | undefined): LocaleSettings {
  const enabled = SHIPPED_LOCALES.filter((locale) => codes.includes(locale));
  const first = codes.find(hasLocale) ?? "en";
  const defaultLocale = enabled.find((locale) => locale === defaultCode) ?? first;
  return { enabled, defaultLocale };
}

// Rules that span fields. Each issue is attached to the field it's about.
const EnvSchema = v.pipe(
  RawEnvSchema,
  v.rawCheck(({ dataset, addIssue }) => {
    if (!dataset.typed) return;
    const env = dataset.value;
    const production = env.NODE_ENV === "production";
    const issue = (key: keyof RawEnv, message: string) =>
      addIssue({
        message,
        path: [{ type: "object", origin: "value", input: dataset.value, key, value: env[key] }],
      });

    if (env.EMAIL_PROVIDER === "smtp") {
      for (const key of ["SMTP_HOST", "SMTP_USER", "SMTP_PASSWORD"] as const) {
        if (!env[key]) issue(key, "is required when EMAIL_PROVIDER is smtp");
      }
    }
    if (production && env.EMAIL_PROVIDER === "console") {
      issue("EMAIL_PROVIDER", "must be smtp in production: console only logs the emails");
    }
    if (production && !env.BETTER_AUTH_URL.startsWith("https://")) {
      issue("BETTER_AUTH_URL", "must be https in production");
    }
    if (env.DEFAULT_LOCALE && !env.LOCALES.includes(env.DEFAULT_LOCALE)) {
      issue("DEFAULT_LOCALE", "must be one of LOCALES");
    }
    if (production && env.TRUSTED_ORIGINS.some((origin) => !origin.startsWith("https://"))) {
      issue("TRUSTED_ORIGINS", "must all be https in production");
    }
    if (env.COOKIE_DOMAIN) {
      const host = new URL(env.BETTER_AUTH_URL).hostname;
      const domain = env.COOKIE_DOMAIN.replace(/^\./, "");
      if (host !== domain && !host.endsWith(`.${domain}`)) {
        issue("COOKIE_DOMAIN", `must be a parent domain of the auth server's host (${host})`);
      }
    }
    if (env.PASSKEY_RP_ID) {
      const host = new URL(env.BETTER_AUTH_URL).hostname;
      if (!env.PASSKEYS) issue("PASSKEY_RP_ID", "is set, but PASSKEYS isn't true");
      const hostname = env.PASSKEY_RP_ID === "localhost" || HOSTNAME.test(env.PASSKEY_RP_ID);
      if (hostname && host !== env.PASSKEY_RP_ID && !host.endsWith(`.${env.PASSKEY_RP_ID}`)) {
        issue("PASSKEY_RP_ID", `must be the auth server's host (${host}) or a parent domain of it`);
      }
    }
    // Half a configuration would show a widget nothing checks, or check tokens no page sends.
    if (env.TURNSTILE_SITE_KEY && !env.TURNSTILE_SECRET_KEY) {
      issue("TURNSTILE_SECRET_KEY", "is required when TURNSTILE_SITE_KEY is set");
    }
    if (env.TURNSTILE_SECRET_KEY && !env.TURNSTILE_SITE_KEY) {
      issue("TURNSTILE_SITE_KEY", "is required when TURNSTILE_SECRET_KEY is set");
    }
    // A client ID without its secret would show a button that can't work.
    for (const [id, secret] of CLIENT_PAIRS) {
      if (env[id] && !env[secret]) issue(secret, `is required when ${id} is set`);
      if (env[secret] && !env[id]) issue(id, `is required when ${secret} is set`);
    }
    if (SSO_KEYS.some((key) => env[key])) {
      for (const key of SSO_KEYS) {
        if (!env[key]) issue(key, "is required when any SSO_* setting is set");
      }
    }
    if (production && env.SSO_DISCOVERY_URL && !env.SSO_DISCOVERY_URL.startsWith("https://")) {
      issue("SSO_DISCOVERY_URL", "must be https in production");
    }
    const identifiers = env.OAUTH_RESOURCES.map((resource) => resource.identifier);
    if (production && identifiers.some((identifier) => !identifier.startsWith("https://"))) {
      issue("OAUTH_RESOURCES", "must all be https in production");
    }
    if (new Set(identifiers).size !== identifiers.length) {
      issue("OAUTH_RESOURCES", "must not list a resource twice");
    }
    if (env.REFRESH_TOKEN_LIFETIME <= env.ACCESS_TOKEN_LIFETIME) {
      issue("REFRESH_TOKEN_LIFETIME", "must be longer than ACCESS_TOKEN_LIFETIME");
    }
    // The OAuth plugin only ever shortens a token for an API; a longer one would be ignored.
    for (const { lifetimes } of env.OAUTH_RESOURCES) {
      if ((lifetimes.accessToken ?? 0) > env.ACCESS_TOKEN_LIFETIME) {
        issue("OAUTH_RESOURCES", "access lifetimes must not be longer than ACCESS_TOKEN_LIFETIME");
      }
      if ((lifetimes.refreshToken ?? 0) > env.REFRESH_TOKEN_LIFETIME) {
        issue(
          "OAUTH_RESOURCES",
          "refresh lifetimes must not be longer than REFRESH_TOKEN_LIFETIME",
        );
      }
    }
    // A registered client gets tokens for the MCP servers only: without one, all it could do
    // is sign people in, which isn't what registration is on for.
    if (
      (env.CLIENT_REGISTRATION ?? "off") !== "off" &&
      !env.OAUTH_RESOURCES.some(({ mcp }) => mcp)
    ) {
      issue(
        "CLIENT_REGISTRATION",
        "needs an MCP server: mark one in OAUTH_RESOURCES with mcp after its URL",
      );
    }
    if (env.OAUTH_API_SCOPES.some(isServiceOnlyScope)) {
      issue("OAUTH_API_SCOPES", "must not use management: or organizations:, the server's own");
    }
    if (env.SCIM && !(env.ORGANIZATION_API && env.MANAGEMENT_API)) {
      issue("SCIM", "needs ORGANIZATION_API=true: directory sync belongs to organizations");
    }
    if (env.SCIM && !env.SCIM_TOKEN_SECRET) {
      issue("SCIM_TOKEN_SECRET", "is required when SCIM is true");
    }
    if (env.SCIM_TOKEN_SECRET && env.SCIM_TOKEN_SECRET === env.BETTER_AUTH_SECRET) {
      issue("SCIM_TOKEN_SECRET", "must not be BETTER_AUTH_SECRET");
    }
    if (env.ORGANIZATION_API && !env.MANAGEMENT_API) {
      issue("ORGANIZATION_API", "needs MANAGEMENT_API=true: it's served on the management API");
    }
    if (
      env.MANAGEMENT_TOKEN_LIFETIME !== undefined &&
      env.MANAGEMENT_TOKEN_LIFETIME > env.ACCESS_TOKEN_LIFETIME
    ) {
      issue("MANAGEMENT_TOKEN_LIFETIME", "must not be longer than ACCESS_TOKEN_LIFETIME");
    }
    if (identifiers.includes(managementResource(env.BETTER_AUTH_URL))) {
      issue("OAUTH_RESOURCES", "must not list the management API: MANAGEMENT_API=true adds it");
    }
    if (new Set(env.OAUTH_API_SCOPES).size !== env.OAUTH_API_SCOPES.length) {
      issue("OAUTH_API_SCOPES", "must not list a scope twice");
    }
    if (env.EMAIL_LOGO_URL && isSvgUrl(env.EMAIL_LOGO_URL)) {
      issue("EMAIL_LOGO_URL", "must be a PNG, JPEG or GIF: mail apps don't show SVG images");
    }
    for (const key of [
      "LOGO_URL",
      "EMAIL_LOGO_URL",
      "PRIVACY_POLICY_URL",
      "TERMS_OF_SERVICE_URL",
    ] as const) {
      if (production && env[key] && !env[key].startsWith("https://")) {
        issue(key, "must be https in production");
      }
    }
  }),
  v.transform(
    (env): ServerEnv => ({
      nodeEnv: env.NODE_ENV,
      isProduction: env.NODE_ENV === "production",
      databaseUrl: env.DATABASE_URL,
      betterAuthSecret: env.BETTER_AUTH_SECRET,
      betterAuthUrl: env.BETTER_AUTH_URL,
      cookieDomain: env.COOKIE_DOMAIN,
      trustedOrigins: env.TRUSTED_ORIGINS,
      trustedProxies: env.TRUSTED_PROXIES,
      email:
        env.EMAIL_PROVIDER === "smtp"
          ? {
              provider: "smtp",
              from: env.EMAIL_FROM,
              host: env.SMTP_HOST ?? "",
              port: env.SMTP_PORT,
              user: env.SMTP_USER ?? "",
              password: env.SMTP_PASSWORD ?? "",
            }
          : { provider: "console", from: env.EMAIL_FROM },
      turnstile:
        env.TURNSTILE_SITE_KEY && env.TURNSTILE_SECRET_KEY
          ? { siteKey: env.TURNSTILE_SITE_KEY, secretKey: env.TURNSTILE_SECRET_KEY }
          : undefined,
      social: socialConfig(env),
      oauth: {
        resources: [
          ...env.OAUTH_RESOURCES.map((resource) => resource.identifier),
          ...(env.MANAGEMENT_API ? [managementResource(env.BETTER_AUTH_URL)] : []),
        ],
        resourceLifetimes: Object.fromEntries([
          ...env.OAUTH_RESOURCES.filter(
            ({ lifetimes }) =>
              lifetimes.accessToken !== undefined || lifetimes.refreshToken !== undefined,
          ).map(({ identifier, lifetimes }) => [identifier, lifetimes] as const),
          ...(env.MANAGEMENT_API
            ? [
                [
                  managementResource(env.BETTER_AUTH_URL),
                  {
                    accessToken:
                      env.MANAGEMENT_TOKEN_LIFETIME ??
                      Math.min(DEFAULT_MANAGEMENT_TOKEN_SECONDS, env.ACCESS_TOKEN_LIFETIME),
                  },
                ] as const,
              ]
            : []),
        ]),
        mcpResources: env.OAUTH_RESOURCES.filter(({ mcp }) => mcp).map(
          ({ identifier }) => identifier,
        ),
        apiScopes: [
          ...env.OAUTH_API_SCOPES,
          ...(env.MANAGEMENT_API ? Object.values(MANAGEMENT_SCOPES) : []),
          ...(env.MANAGEMENT_API && env.ORGANIZATION_API ? Object.values(ORGANIZATION_SCOPES) : []),
          ...(env.MANAGEMENT_API && env.ORGANIZATION_API && env.SCIM
            ? [ORGANIZATION_DIRECTORY_SCOPE]
            : []),
        ],
        mcpClientHosts: env.MCP_CLIENT_HOSTS,
        clientRegistration: env.CLIENT_REGISTRATION ?? "off",
        ...(env.MANAGEMENT_API
          ? { managementResource: managementResource(env.BETTER_AUTH_URL) }
          : {}),
        organizationApi: Boolean(env.MANAGEMENT_API && env.ORGANIZATION_API),
      },
      tokenLifetimes: {
        accessToken: env.ACCESS_TOKEN_LIFETIME,
        idToken: env.ID_TOKEN_LIFETIME,
        refreshToken: env.REFRESH_TOKEN_LIFETIME,
      },
      twoFactorRequiredForAdmins: env.TWO_FACTOR_REQUIRED_FOR_ADMINS ?? false,
      passkeys: env.PASSKEYS
        ? { rpId: env.PASSKEY_RP_ID ?? new URL(env.BETTER_AUTH_URL).hostname }
        : undefined,
      accountPicker: env.ACCOUNT_PICKER ?? false,
      scim: env.SCIM && env.SCIM_TOKEN_SECRET ? { tokenSecret: env.SCIM_TOKEN_SECRET } : undefined,
      activityRetentionDays: env.ACTIVITY_RETENTION_DAYS ?? 90,
      appName: env.APP_NAME ?? DEFAULT_APP_NAME,
      locales: localeSettingsFrom(env.LOCALES, env.DEFAULT_LOCALE),
      logoUrl: env.LOGO_URL,
      emailLogoUrl:
        env.EMAIL_LOGO_URL ?? (env.LOGO_URL && !isSvgUrl(env.LOGO_URL) ? env.LOGO_URL : undefined),
      legal: {
        privacyPolicyUrl: env.PRIVACY_POLICY_URL,
        termsOfServiceUrl: env.TERMS_OF_SERVICE_URL,
      },
    }),
  ),
);

export type EnvResult = { ok: true; env: ServerEnv } | { ok: false; errors: string[] };

/**
 * Parses a set of environment variables. Errors name the variable and the rule, never the
 * value, so a secret never ends up in a log.
 */
export function parseEnv(source: Record<string, string | undefined>): EnvResult {
  const result = v.safeParse(EnvSchema, source);
  if (result.success) return { ok: true, env: result.output };
  const errors = result.issues.map((issue) => {
    const key = issue.path?.map((item) => String(item.key)).join(".") ?? "env";
    return `${key} ${issue.message}`;
  });
  return { ok: false, errors };
}
