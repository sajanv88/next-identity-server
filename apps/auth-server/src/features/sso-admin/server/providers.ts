import "server-only";
import {
  addOrganizationSsoProvider,
  createOrganization,
  db,
  deleteOrphanOrganization,
  deleteSsoProvider,
  type Executor,
  getOrganization,
  getSsoProvider,
  linkSsoProvider,
  listSsoProviders,
  type OrganizationSummary,
  organizationOfProvider,
  recordOrganizationAction,
  revokeUserOAuthTokens,
  type SsoProviderSummary,
  setOrganizationDomains,
  setOrganizationRequireSso,
  setOrganizationRequireTwoFactor,
  setSsoProviderOidcConfig,
  setSsoProviderSamlConfig,
  ssoProviderIdTaken,
  updateSsoProvider,
} from "@repo/db";
import * as samlify from "samlify";
import type { AuthCaller } from "@/shared/auth/endpoint";
import { discoverOidcIdp, fetchSamlMetadata, type IdpFetch } from "@/shared/auth/idp-documents";
import {
  organizationDomainRecord,
  verifyOrganizationDomains,
} from "@/shared/auth/organization-domains";
import { selfSignedSigningKey } from "@/shared/auth/saml-signing";
import { END_SSO_SESSIONS_PATH } from "@/shared/auth/single-sign-on";
import { env, type ServerEnv } from "@/shared/config/env";
import type {
  AddOidcProviderInput,
  AddSamlProviderInput,
  MetadataSource,
  ProviderSettingsInput,
} from "../schemas/sso-provider";
import type { SsoProviderView, SsoResult } from "../types";
import { certificateWarning, readSamlMetadata, type SamlIdp } from "./saml-metadata";

export const SSO_PATH = "/admin/sso";

export function ssoProviderPath(providerId: string) {
  return `${SSO_PATH}/${providerId}` as const;
}

export type SsoAdminDeps = {
  call: AuthCaller;
  db: Executor;
  /** Ends the sessions an organization's policies no longer allow, once they've tightened. */
  endPolicySessions: (organizationId: string) => Promise<unknown>;
  env: Pick<ServerEnv, "betterAuthUrl" | "betterAuthSecret" | "isProduction">;
  fetchIdp?: IdpFetch;
  resolveTxt?: (name: string) => Promise<string[][]>;
};

/**
 * Ids other sign-ins use for their accounts: a provider with one of them could claim those
 * accounts. The plugin's registration refuses them too; a provider added without it must.
 */
const RESERVED_IDS = new Set(["credential", "email", "google", "microsoft", "github", "sso"]);

const PROVIDER_ID = /^[a-z0-9][a-z0-9-]{0,62}$/;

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

/** The NameID asked of a SAML provider: the email address, which every IdP can send. */
export const EMAIL_NAME_ID = "urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress";

function redirectUri(baseUrl: string, providerId: string): string {
  return `${baseUrl}/api/auth/sso/callback/${providerId}`;
}

/** Our SAML metadata's address, which is also our entity ID: the plugin serves it. */
function samlEntityId(baseUrl: string, providerId: string): string {
  return `${baseUrl}/api/auth/sso/saml2/sp/metadata?providerId=${providerId}`;
}

function samlAcsUrl(baseUrl: string, providerId: string): string {
  return `${baseUrl}/api/auth/sso/saml2/sp/acs/${providerId}`;
}

/**
 * For an IdP that asks for signed sign-in requests: a key of this provider's own, kept in its
 * row as the plugin reads it, and our metadata with its certificate, for the IdP to check
 * them with.
 */
async function requestSigning(baseUrl: string, providerId: string, name: string) {
  const key = await selfSignedSigningKey(`${name} SAML sign-in requests`);
  const metadata = samlify
    .SPMetadata({
      entityID: samlEntityId(baseUrl, providerId),
      assertionConsumerService: [
        {
          Binding: samlify.Constants.namespace.binding.post,
          Location: samlAcsUrl(baseUrl, providerId),
        },
      ],
      wantAssertionsSigned: true,
      authnRequestsSigned: true,
      nameIDFormat: [EMAIL_NAME_ID],
      signingCert: key.certificate,
    })
    .getMetadata();
  return { authnRequestsSigned: true, privateKey: key.privateKey, spMetadata: { metadata } };
}

/** The certificate our metadata gives the IdP for checking our requests, when we sign them. */
function requestSigningCertificate(config: Record<string, unknown>): string | undefined {
  const metadata = (config.spMetadata as { metadata?: unknown } | undefined)?.metadata;
  if (config.authnRequestsSigned !== true || typeof metadata !== "string") return undefined;
  const certificate = samlify.SPMetadata(metadata).getX509Certificate("signing");
  const base64 = Array.isArray(certificate) ? certificate[0] : certificate;
  if (typeof base64 !== "string") return undefined;
  const lines = base64.replace(/\s+/g, "").match(/.{1,64}/g) ?? [];
  return `-----BEGIN CERTIFICATE-----\n${lines.join("\n")}\n-----END CERTIFICATE-----`;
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

/**
 * Ends the sessions that came through the provider, and those people's apps' tokens, through
 * Better Auth, so the apps are told (back-channel logout).
 */
async function endProviderSessions(call: AuthCaller, providerId: string): Promise<boolean> {
  const ended = await call({ path: END_SSO_SESSIONS_PATH, body: { providerId } });
  return ended.ok;
}

type OidcRegistration = { issuer: string; oidcConfig: Record<string, unknown> };
type SamlRegistration = { issuer: string; samlConfig: Record<string, unknown> };

/** What the SSO plugin's registration takes for an OpenID Connect provider, from its issuer. */
async function oidcRegistration(
  deps: Pick<SsoAdminDeps, "env" | "fetchIdp">,
  input: { issuer: string; clientId: string; clientSecret: string },
): Promise<SsoResult<{ registration: OidcRegistration }>> {
  const discovered = await discoverOidcIdp(input.issuer, {
    env: deps.env,
    ...(deps.fetchIdp ? { fetchIdp: deps.fetchIdp } : {}),
  });
  if (!discovered.ok) return { ok: false, problem: `issuer-${discovered.problem}` };
  const config = discovered.value;
  return {
    ok: true,
    registration: {
      issuer: config.issuer,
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
  };
}

/**
 * The provider's oidcConfig as the plugin's registration stores it (with skipDiscovery), for a
 * provider added without the plugin. sso-admin.test.ts holds it to what the plugin writes.
 */
export function storedOidcConfig({ issuer, oidcConfig: config }: OidcRegistration): string {
  return JSON.stringify({
    issuer,
    clientId: config.clientId,
    clientSecret: config.clientSecret,
    authorizationEndpoint: config.authorizationEndpoint,
    tokenEndpoint: config.tokenEndpoint,
    tokenEndpointAuthentication: config.tokenEndpointAuthentication || "client_secret_basic",
    privateKeyId: config.privateKeyId,
    privateKeyAlgorithm: config.privateKeyAlgorithm,
    jwksEndpoint: config.jwksEndpoint,
    pkce: config.pkce,
    discoveryEndpoint: config.discoveryEndpoint || `${issuer}/.well-known/openid-configuration`,
    mapping: config.mapping,
    scopes: config.scopes,
    userInfoEndpoint: config.userInfoEndpoint,
    overrideUserInfo: false,
  });
}

/** The provider's samlConfig as the plugin's registration stores it, likewise. */
export function storedSamlConfig({ issuer, samlConfig: config }: SamlRegistration): string {
  return JSON.stringify({
    issuer,
    entryPoint: config.entryPoint,
    cert: config.cert,
    audience: config.audience,
    callbackUrl: config.callbackUrl,
    idpInitiatedCallbackUrl: config.idpInitiatedCallbackUrl,
    idpMetadata: config.idpMetadata,
    spMetadata: config.spMetadata,
    wantAssertionsSigned: config.wantAssertionsSigned,
    authnRequestsSigned: config.authnRequestsSigned,
    signatureAlgorithm: config.signatureAlgorithm,
    digestAlgorithm: config.digestAlgorithm,
    identifierFormat: config.identifierFormat,
    privateKey: config.privateKey,
    mapping: config.mapping,
  });
}

export async function addOidcProvider(
  deps: SsoAdminDeps,
  input: AddOidcProviderInput,
): Promise<SsoResult<{ providerId: string }>> {
  const built = await oidcRegistration(deps, input);
  if (!built.ok) return built;
  const providerId = await newProviderId(deps.db, input.name);
  return withOrganization(deps, input, providerId, () =>
    deps.call({
      path: "/sso/register",
      body: {
        providerId,
        domain: input.domains.join(","),
        name: input.name,
        ...built.registration,
      },
    }),
  );
}

/**
 * A provider added here signs in for an organization of its own, named after it, which claims
 * its domains first (so two providers can't both have one), then the plugin registers the
 * provider, and it's linked. A refused registration leaves no organization behind.
 */
async function withOrganization(
  deps: Pick<SsoAdminDeps, "db">,
  input: { name: string; domains: string[] },
  providerId: string,
  register: () => Promise<{ ok: boolean }>,
): Promise<SsoResult<{ providerId: string }>> {
  const organization = await createOrganization(deps.db, {
    name: input.name,
    domains: input.domains,
  });
  if (organization.status !== "created") return { ok: false, problem: "domain-taken" };
  const registered = await register().catch(() => ({ ok: false }));
  if (!registered.ok || !(await linkSsoProvider(deps.db, providerId, organization.id))) {
    await deleteOrphanOrganization(deps.db, organization.id);
    return { ok: false, problem: "failed" };
  }
  return { ok: true, providerId };
}

/** The IdP's metadata, from the XML pasted, else from its address. */
async function samlMetadata(
  deps: Pick<SsoAdminDeps, "env" | "fetchIdp">,
  source: MetadataSource,
): Promise<SsoResult<{ xml: string; idp: SamlIdp }>> {
  let xml = source.metadataXml;
  if (!xml && source.metadataUrl) {
    const fetched = await fetchSamlMetadata(source.metadataUrl, {
      env: deps.env,
      ...(deps.fetchIdp ? { fetchIdp: deps.fetchIdp } : {}),
    });
    if (!fetched.ok) return { ok: false, problem: `metadata-${fetched.problem}` };
    xml = fetched.value;
  }
  if (!xml) return { ok: false, problem: "metadata-missing" };
  const read = readSamlMetadata(xml);
  return read.ok ? { ok: true, xml, idp: read.value } : read;
}

/** What the plugin's registration takes for a SAML provider, from the IdP's metadata. */
async function samlRegistration(
  deps: Pick<SsoAdminDeps, "env" | "fetchIdp">,
  providerId: string,
  name: string,
  source: MetadataSource,
): Promise<SsoResult<{ registration: SamlRegistration }>> {
  const metadata = await samlMetadata(deps, source);
  if (!metadata.ok) return metadata;
  const signing = metadata.idp.wantsSignedRequests
    ? await requestSigning(deps.env.betterAuthUrl, providerId, name)
    : {};
  return {
    ok: true,
    registration: {
      issuer: samlEntityId(deps.env.betterAuthUrl, providerId),
      samlConfig: {
        entryPoint: metadata.idp.ssoUrl,
        idpMetadata: { metadata: metadata.xml },
        wantAssertionsSigned: true,
        identifierFormat: EMAIL_NAME_ID,
        ...signing,
      },
    },
  };
}

export async function addSamlProvider(
  deps: SsoAdminDeps,
  input: AddSamlProviderInput,
): Promise<SsoResult<{ providerId: string }>> {
  const providerId = await newProviderId(deps.db, input.name);
  const built = await samlRegistration(deps, providerId, input.name, input);
  if (!built.ok) return built;
  return withOrganization(deps, input, providerId, () =>
    deps.call({
      path: "/sso/register",
      body: {
        providerId,
        domain: input.domains.join(","),
        name: input.name,
        ...built.registration,
      },
    }),
  );
}

/** A provider's id for a new one with this name: what its addresses will carry. */
export function nextProviderId(database: Executor, name: string): Promise<string> {
  return newProviderId(database, name);
}

/** The addresses an IdP needs before a provider with this id exists. */
export function providerAddresses(baseUrl: string, providerId: string) {
  return {
    redirectUri: redirectUri(baseUrl, providerId),
    acsUrl: samlAcsUrl(baseUrl, providerId),
    entityId: samlEntityId(baseUrl, providerId),
  };
}

export type OrganizationProviderInput =
  | {
      protocol: "oidc";
      providerId: string;
      name: string;
      issuer: string;
      clientId: string;
      clientSecret: string;
    }
  | ({ protocol: "saml"; providerId: string; name: string } & MetadataSource);

/**
 * A provider for an organization that exists, from its setup link: built as the admin screen's
 * are, then written in the shape the plugin's registration writes (only admins may call it),
 * off until it's tested and turned on.
 */
export async function addOrganizationProvider(
  deps: Pick<SsoAdminDeps, "db" | "env" | "fetchIdp">,
  organizationId: string,
  input: OrganizationProviderInput,
): Promise<SsoResult<{ providerId: string }>> {
  if (!PROVIDER_ID.test(input.providerId) || RESERVED_IDS.has(input.providerId)) {
    return { ok: false, problem: "id-taken" };
  }
  const built =
    input.protocol === "oidc"
      ? await oidcRegistration(deps, input)
      : await samlRegistration(deps, input.providerId, input.name, input);
  if (!built.ok) return built;
  const added = await addOrganizationSsoProvider(deps.db, organizationId, {
    providerId: input.providerId,
    name: input.name,
    issuer: built.registration.issuer,
    oidcConfig: "oidcConfig" in built.registration ? storedOidcConfig(built.registration) : null,
    samlConfig: "samlConfig" in built.registration ? storedSamlConfig(built.registration) : null,
  });
  return added === "added"
    ? { ok: true, providerId: input.providerId }
    : { ok: false, problem: "id-taken" };
}

/**
 * New metadata from the same IdP, as when it rotates its signing certificate. Another IdP's is
 * refused: the accounts linked to this provider are that IdP's people.
 */
export async function replaceSamlMetadata(
  deps: Pick<SsoAdminDeps, "db" | "env" | "fetchIdp">,
  providerId: string,
  source: MetadataSource,
): Promise<SsoResult> {
  const provider = await getSsoProvider(deps.db, providerId);
  const config = parsedConfig(provider?.samlConfig ?? null);
  if (!config) return { ok: false, problem: "not-found" };
  const metadata = await samlMetadata(deps, source);
  if (!metadata.ok) return metadata;
  if (metadata.idp.entityId !== storedIdp(config)?.entityId) {
    return { ok: false, problem: "metadata-other-idp" };
  }
  const idpMetadata = (config.idpMetadata ?? {}) as Record<string, unknown>;
  const signing =
    metadata.idp.wantsSignedRequests && config.authnRequestsSigned !== true && provider
      ? await requestSigning(deps.env.betterAuthUrl, providerId, provider.name)
      : {};
  const saved = await setSsoProviderSamlConfig(
    deps.db,
    providerId,
    JSON.stringify({
      ...config,
      ...signing,
      entryPoint: metadata.idp.ssoUrl,
      idpMetadata: { ...idpMetadata, metadata: metadata.xml },
    }),
  );
  return saved ? { ok: true } : { ok: false, problem: "not-found" };
}

function storedIdp(config: Record<string, unknown>): SamlIdp | undefined {
  const xml = (config.idpMetadata as { metadata?: unknown } | undefined)?.metadata;
  if (typeof xml !== "string") return undefined;
  const read = readSamlMetadata(xml);
  return read.ok ? read.value : undefined;
}

/** Checks the records of the provider's organization's unverified domains, and marks those found. */
export async function verifyProviderDomains(
  deps: Pick<SsoAdminDeps, "db" | "env" | "resolveTxt" | "endPolicySessions">,
  providerId: string,
): Promise<SsoResult<{ missing: string[] }>> {
  const organizationId = await organizationOfProvider(deps.db, providerId);
  const checked =
    organizationId &&
    (await verifyOrganizationDomains(
      {
        db: deps.db,
        secret: deps.env.betterAuthSecret,
        ...(deps.resolveTxt ? { resolveTxt: deps.resolveTxt } : {}),
      },
      organizationId,
    ));
  if (!checked) return { ok: false, problem: "not-found" };
  await deps.endPolicySessions(organizationId);
  return { ok: true, missing: checked.missing };
}

/**
 * Its name and switches. "Require single sign-on" and "Require two-factor" are its
 * organization's, for every provider it has; for an organization the platform made, the
 * platform sets them, so they're left as they are.
 */
export async function updateProviderSettings(
  deps: Pick<SsoAdminDeps, "db" | "call" | "endPolicySessions"> & { actorUserId: string },
  input: ProviderSettingsInput,
): Promise<SsoResult> {
  const updated = await updateSsoProvider(deps.db, input.providerId, {
    name: input.name,
    disabled: !input.enabled,
    allowSignUp: input.allowSignUp,
  });
  if (!updated) return { ok: false, problem: "not-found" };
  const organizationId = await organizationOfProvider(deps.db, input.providerId);
  const organization = organizationId ? await getOrganization(deps.db, organizationId) : undefined;
  if (organization && !organization.createdByClient && organization.requireSso !== input.enforced) {
    await setOrganizationRequireSso(deps.db, organization.id, input.enforced);
    await recordOrganizationAction(deps.db, {
      organizationId: organization.id,
      action: "organization.require_sso",
      actor: { userId: deps.actorUserId },
      detail: input.enforced ? "on" : "off",
    });
  }
  if (
    organization &&
    !organization.createdByClient &&
    organization.requireTwoFactor !== input.requireTwoFactor
  ) {
    await setOrganizationRequireTwoFactor(deps.db, organization.id, input.requireTwoFactor);
    await recordOrganizationAction(deps.db, {
      organizationId: organization.id,
      action: "organization.require_two_factor",
      actor: { userId: deps.actorUserId },
      detail: input.requireTwoFactor ? "on" : "off",
    });
  }
  if (!input.enabled && !(await endProviderSessions(deps.call, input.providerId))) {
    return { ok: false, problem: "sessions-not-ended" };
  }
  if (organizationId) await deps.endPolicySessions(organizationId);
  return { ok: true };
}

/** The provider's organization's domains: kept ones stay verified, new ones need their record. */
export async function updateProviderDomains(
  deps: Pick<SsoAdminDeps, "db">,
  providerId: string,
  domains: string[],
): Promise<SsoResult> {
  const organizationId = await organizationOfProvider(deps.db, providerId);
  const updated = organizationId
    ? await setOrganizationDomains(deps.db, organizationId, domains)
    : "not-found";
  return updated === "updated" ? { ok: true } : { ok: false, problem: updated };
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
  deps: Pick<SsoAdminDeps, "db" | "call">,
  providerId: string,
  confirmation: string,
): Promise<SsoResult> {
  const provider = await getSsoProvider(deps.db, providerId);
  if (!provider) return { ok: false, problem: "not-found" };
  if (confirmation.trim().toLowerCase() !== provider.name.trim().toLowerCase()) {
    return { ok: false, problem: "confirmation" };
  }
  if (!(await endProviderSessions(deps.call, providerId))) return { ok: false, problem: "failed" };
  const organizationId = await organizationOfProvider(deps.db, providerId);
  const userIds = await deleteSsoProvider(deps.db, providerId);
  if (!userIds) return { ok: false, problem: "not-found" };
  for (const userId of userIds) await revokeUserOAuthTokens(deps.db, userId);
  // An organization made for this provider goes with it, so its domains are free again.
  if (organizationId) await deleteOrphanOrganization(deps.db, organizationId);
  return { ok: true };
}

export function providerView(
  deps: Pick<SsoAdminDeps, "env">,
  provider: NonNullable<Awaited<ReturnType<typeof getSsoProvider>>>,
  organization: OrganizationSummary | undefined,
): SsoProviderView {
  const base = deps.env.betterAuthUrl;
  const oidc = parsedConfig(provider.oidcConfig);
  const saml = parsedConfig(provider.samlConfig);
  const idp = saml ? storedIdp(saml) : undefined;
  return {
    providerId: provider.providerId,
    name: provider.name,
    protocol: provider.protocol,
    oidc: oidc
      ? {
          issuer: provider.issuer,
          clientId: typeof oidc.clientId === "string" ? oidc.clientId : undefined,
          redirectUri: redirectUri(base, provider.providerId),
        }
      : undefined,
    saml: saml
      ? {
          acsUrl: samlAcsUrl(base, provider.providerId),
          requestSigningCertificate: requestSigningCertificate(saml),
          entityId: provider.issuer,
          metadataUrl: samlEntityId(base, provider.providerId),
          idpEntityId: idp?.entityId,
          certificatesExpire: (idp?.certificatesExpire ?? []).map((date) => date.toISOString()),
          certificateWarning: idp ? certificateWarning(idp.certificatesExpire) : undefined,
        }
      : undefined,
    domains: (organization?.domains ?? []).map(({ domain, verified }) => ({
      domain,
      verified,
      record: organization
        ? organizationDomainRecord(deps.env.betterAuthSecret, organization.id, domain)
        : { name: "", value: "" },
    })),
    domainVerified: provider.domainVerified,
    disabled: provider.disabled,
    enforced: organization?.requireSso ?? provider.enforced,
    requireTwoFactor: organization?.requireTwoFactor ?? false,
    organization: organization && {
      name: organization.name,
      fromPlatform: organization.createdByClient !== null,
    },
    allowSignUp: provider.allowSignUp,
    accounts: provider.accounts,
  };
}

export function listProvidersForAdmin(): Promise<SsoProviderSummary[]> {
  return listSsoProviders(db);
}

export async function providerForAdmin(providerId: string): Promise<SsoProviderView | undefined> {
  const provider = await getSsoProvider(db, providerId);
  if (!provider) return undefined;
  const organizationId = await organizationOfProvider(db, providerId);
  const organization = organizationId ? await getOrganization(db, organizationId) : undefined;
  return providerView({ env: env() }, provider, organization);
}
