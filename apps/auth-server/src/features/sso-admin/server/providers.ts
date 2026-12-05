import "server-only";
import { createHmac } from "node:crypto";
import { Resolver } from "node:dns/promises";
import {
  db,
  deleteSsoProvider,
  type Executor,
  endSsoProviderSessions,
  getSsoProvider,
  listSsoProviders,
  markSsoProviderDomainsVerified,
  revokeUserOAuthTokens,
  type SsoProviderSummary,
  setSsoProviderDomains,
  setSsoProviderOidcConfig,
  ssoProviderIdTaken,
  ssoProvidersWithDomains,
  updateSsoProvider,
} from "@repo/db";
import type { AuthCaller } from "@/shared/auth/endpoint";
import { discoverOidcIdp, type IdpFetch } from "@/shared/auth/idp-documents";
import { env, type ServerEnv } from "@/shared/config/env";
import type { AddOidcProviderInput, ProviderSettingsInput } from "../schemas/sso-provider";
import type { SsoProviderView, SsoResult } from "../types";

export const SSO_PATH = "/admin/sso";

export function ssoProviderPath(providerId: string) {
  return `${SSO_PATH}/${providerId}` as const;
}

/** Where a domain's owner proves it's theirs: a TXT record under the domain. */
export const DOMAIN_RECORD_NAME = "_next-identity-sso";

export type SsoAdminDeps = {
  call: AuthCaller;
  db: Executor;
  env: Pick<ServerEnv, "betterAuthUrl" | "betterAuthSecret" | "isProduction">;
  fetchIdp?: IdpFetch;
  resolveTxt?: (name: string) => Promise<string[][]>;
};

const RESERVED_IDS = new Set(["credential", "email", "google", "microsoft", "github", "sso"]);

function slug(name: string): string {
  const base = name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  if (!base) return "provider";
  return RESERVED_IDS.has(base) ? `${base}-sso` : base;
}

/** The provider's id, in its callback address: from its name, numbered when it's taken. */
async function newProviderId(database: Executor, name: string): Promise<string> {
  const base = slug(name);
  for (let n = 1; ; n++) {
    const id = n === 1 ? base : `${base}-${n}`;
    if (!(await ssoProviderIdTaken(database, id))) return id;
  }
}

export function domainRecord(
  secret: string,
  providerId: string,
  domain: string,
): { name: string; value: string } {
  const token = createHmac("sha256", secret)
    .update(`sso-domain:${providerId}:${domain}`)
    .digest("base64url")
    .slice(0, 32);
  return { name: `${DOMAIN_RECORD_NAME}.${domain}`, value: `next-identity-sso=${token}` };
}

function resolveTxt(name: string): Promise<string[][]> {
  return new Resolver({ timeout: 3_000, tries: 2 }).resolveTxt(name);
}

function redirectUri(baseUrl: string, providerId: string): string {
  return `${baseUrl}/api/auth/sso/callback/${providerId}`;
}

function parsedConfig(json: string | null): Record<string, unknown> | undefined {
  if (!json) return undefined;
  try {
    const parsed: unknown = JSON.parse(json);
    return typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/** Ends the sessions that came through the provider, and those people's apps' tokens. */
async function endProviderSessions(database: Executor, providerId: string): Promise<void> {
  for (const userId of await endSsoProviderSessions(database, providerId)) {
    await revokeUserOAuthTokens(database, userId);
  }
}

export async function addOidcProvider(
  deps: SsoAdminDeps,
  input: AddOidcProviderInput,
): Promise<SsoResult<{ providerId: string }>> {
  const discovered = await discoverOidcIdp(input.issuer, {
    env: deps.env,
    ...(deps.fetchIdp ? { fetchIdp: deps.fetchIdp } : {}),
  });
  if (!discovered.ok) return { ok: false, problem: `issuer-${discovered.problem}` };
  if ((await ssoProvidersWithDomains(deps.db, input.domains)).length > 0) {
    return { ok: false, problem: "domain-taken" };
  }

  const config = discovered.value;
  const providerId = await newProviderId(deps.db, input.name);
  const registered = await deps.call({
    path: "/sso/register",
    body: {
      providerId,
      issuer: config.issuer,
      domain: input.domains.join(","),
      name: input.name,
      oidcConfig: {
        clientId: input.clientId,
        clientSecret: input.clientSecret,
        skipDiscovery: true,
        discoveryEndpoint: config.discoveryEndpoint,
        authorizationEndpoint: config.authorizationEndpoint,
        tokenEndpoint: config.tokenEndpoint,
        jwksEndpoint: config.jwksEndpoint,
        ...(config.userInfoEndpoint ? { userInfoEndpoint: config.userInfoEndpoint } : {}),
        tokenEndpointAuthentication:
          config.tokenEndpointAuthentication === "client_secret_post"
            ? "client_secret_post"
            : "client_secret_basic",
        pkce: true,
        scopes: ["openid", "email", "profile"],
      },
    },
  });
  return registered.ok ? { ok: true, providerId } : { ok: false, problem: "failed" };
}

export async function verifyProviderDomains(
  deps: Pick<SsoAdminDeps, "db" | "env" | "resolveTxt">,
  providerId: string,
): Promise<SsoResult<{ missing: string[] }>> {
  const provider = await getSsoProvider(deps.db, providerId);
  if (!provider) return { ok: false, problem: "not-found" };
  const lookup = deps.resolveTxt ?? resolveTxt;
  const missing: string[] = [];
  for (const domain of provider.domains) {
    const record = domainRecord(deps.env.betterAuthSecret, providerId, domain);
    const found = await lookup(record.name).catch(() => []);
    if (!found.some((chunks) => chunks.join("") === record.value)) missing.push(domain);
  }
  if (
    missing.length === 0 &&
    !(await markSsoProviderDomainsVerified(deps.db, providerId, provider.domains))
  ) {
    return { ok: false, problem: "changed" };
  }
  return { ok: true, missing };
}

export async function updateProviderSettings(
  deps: Pick<SsoAdminDeps, "db">,
  input: ProviderSettingsInput,
): Promise<SsoResult> {
  const updated = await updateSsoProvider(deps.db, input.providerId, {
    name: input.name,
    disabled: !input.enabled,
    enforced: input.enforced,
    allowSignUp: input.allowSignUp,
  });
  if (!updated) return { ok: false, problem: "not-found" };
  if (!input.enabled) await endProviderSessions(deps.db, input.providerId);
  return { ok: true };
}

export async function updateProviderDomains(
  deps: Pick<SsoAdminDeps, "db">,
  providerId: string,
  domains: string[],
): Promise<SsoResult> {
  if ((await ssoProvidersWithDomains(deps.db, domains, providerId)).length > 0) {
    return { ok: false, problem: "domain-taken" };
  }
  return (await setSsoProviderDomains(deps.db, providerId, domains))
    ? { ok: true }
    : { ok: false, problem: "not-found" };
}

export async function rotateProviderSecret(
  deps: Pick<SsoAdminDeps, "db">,
  providerId: string,
  clientSecret: string,
): Promise<SsoResult> {
  const provider = await getSsoProvider(deps.db, providerId);
  const config = parsedConfig(provider?.oidcConfig ?? null);
  if (!config) return { ok: false, problem: "not-found" };
  const saved = await setSsoProviderOidcConfig(
    deps.db,
    providerId,
    JSON.stringify({ ...config, clientSecret }),
  );
  return saved ? { ok: true } : { ok: false, problem: "not-found" };
}

export async function deleteProvider(
  deps: Pick<SsoAdminDeps, "db">,
  providerId: string,
  confirmation: string,
): Promise<SsoResult> {
  const provider = await getSsoProvider(deps.db, providerId);
  if (!provider) return { ok: false, problem: "not-found" };
  if (confirmation.trim().toLowerCase() !== provider.name.trim().toLowerCase()) {
    return { ok: false, problem: "confirmation" };
  }
  const userIds = await deleteSsoProvider(deps.db, providerId);
  if (!userIds) return { ok: false, problem: "not-found" };
  for (const userId of userIds) await revokeUserOAuthTokens(deps.db, userId);
  return { ok: true };
}

export function providerView(
  deps: Pick<SsoAdminDeps, "env">,
  provider: NonNullable<Awaited<ReturnType<typeof getSsoProvider>>>,
): SsoProviderView {
  const oidc = parsedConfig(provider.oidcConfig);
  return {
    providerId: provider.providerId,
    name: provider.name,
    protocol: provider.protocol,
    issuer: provider.issuer,
    clientId: typeof oidc?.clientId === "string" ? oidc.clientId : undefined,
    redirectUri: redirectUri(deps.env.betterAuthUrl, provider.providerId),
    domains: provider.domains.map((domain) => ({
      domain,
      record: domainRecord(deps.env.betterAuthSecret, provider.providerId, domain),
    })),
    domainVerified: provider.domainVerified,
    disabled: provider.disabled,
    enforced: provider.enforced,
    allowSignUp: provider.allowSignUp,
    accounts: provider.accounts,
  };
}

export function listProvidersForAdmin(): Promise<SsoProviderSummary[]> {
  return listSsoProviders(db);
}

export async function providerForAdmin(providerId: string): Promise<SsoProviderView | undefined> {
  const provider = await getSsoProvider(db, providerId);
  return provider ? providerView({ env: env() }, provider) : undefined;
}
