import { fetchClientMetadataResource } from "@better-auth/cimd/node";
import { isPublicRoutableHost } from "@better-auth/core/utils/host";
import {
  computeDiscoveryUrl,
  DEFAULT_MAX_SAML_METADATA_SIZE,
  DiscoveryError,
  type HydratedOIDCConfig,
  normalizeDiscoveryUrls,
  type OIDCDiscoveryDocument,
  selectTokenEndpointAuthMethod,
  validateDiscoveryDocument,
} from "@better-auth/sso";
import type { ServerEnv } from "@/shared/config/env";

// What an admin points us at when adding a company identity provider: its OpenID Connect
// discovery document, or its SAML metadata. Fetched here, not by the plugin, whose discovery
// would need the provider's origin in trustedOrigins, which is app-wide.

export type IdpFetch = (url: string, init: RequestInit) => Promise<Response>;

export type IdpDocumentProblem =
  | "invalid-url"
  | "unreachable"
  | "refused"
  | "too-large"
  | "unreadable"
  | "incomplete"
  | "issuer-mismatch"
  | "private-address";

export type IdpDocumentResult<T> =
  | { ok: true; value: T }
  | { ok: false; problem: IdpDocumentProblem };

const TIMEOUT_MS = 5_000;
const MAX_DISCOVERY_BYTES = 64 * 1024;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function isLocalHost(url: URL): boolean {
  return (
    LOCAL_HOSTS.has(url.hostname) ||
    url.hostname === "localtest.me" ||
    url.hostname.endsWith(".localtest.me")
  );
}

/**
 * HTTPS on a public address only, resolved once, redirects never followed (the client metadata
 * transport). Outside production, this machine and *.localtest.me too, over http, for a
 * Keycloak in development and E2E.
 */
export function idpFetch(env: Pick<ServerEnv, "isProduction">): IdpFetch {
  return async (url, init) => {
    if (!env.isProduction && isLocalHost(new URL(url))) {
      return fetch(url, { ...init, redirect: "manual" });
    }
    return fetchClientMetadataResource(url, init);
  };
}

function publicEndpoint(value: string, env: Pick<ServerEnv, "isProduction">): boolean {
  if (!allowedUrl(value, env)) return false;
  const url = new URL(value);
  return isPublicRoutableHost(url.hostname) || (!env.isProduction && isLocalHost(url));
}

function allowedUrl(value: string, env: Pick<ServerEnv, "isProduction">): boolean {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  if (url.username || url.password || url.hash) return false;
  if (url.protocol === "https:") return true;
  return url.protocol === "http:" && !env.isProduction && isLocalHost(url);
}

async function readCapped(response: Response, maxBytes: number): Promise<string | undefined> {
  if (Number(response.headers.get("content-length") ?? 0) > maxBytes) {
    await response.body?.cancel();
    return undefined;
  }
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      return undefined;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

async function fetchDocument(
  fetchIdp: IdpFetch,
  url: string,
  accept: string,
  maxBytes: number,
): Promise<IdpDocumentResult<string>> {
  let response: Response;
  try {
    response = await fetchIdp(url, {
      method: "GET",
      headers: { accept },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return { ok: false, problem: "unreachable" };
  }
  if (response.status !== 200) {
    await response.body?.cancel();
    return { ok: false, problem: "refused" };
  }
  try {
    const text = await readCapped(response, maxBytes);
    return text === undefined ? { ok: false, problem: "too-large" } : { ok: true, value: text };
  } catch {
    return { ok: false, problem: "unreachable" };
  }
}

/** An OpenID Connect provider's endpoints, from its discovery document, checked against `issuer`. */
export async function discoverOidcIdp(
  issuer: string,
  { env, fetchIdp = idpFetch(env) }: { env: Pick<ServerEnv, "isProduction">; fetchIdp?: IdpFetch },
): Promise<IdpDocumentResult<HydratedOIDCConfig>> {
  if (!allowedUrl(issuer, env)) return { ok: false, problem: "invalid-url" };
  const discoveryEndpoint = computeDiscoveryUrl(issuer);
  const fetched = await fetchDocument(
    fetchIdp,
    discoveryEndpoint,
    "application/json",
    MAX_DISCOVERY_BYTES,
  );
  if (!fetched.ok) return fetched;

  let document: OIDCDiscoveryDocument;
  try {
    document = JSON.parse(fetched.value) as OIDCDiscoveryDocument;
  } catch {
    return { ok: false, problem: "unreadable" };
  }
  if (typeof document !== "object" || document === null) {
    return { ok: false, problem: "unreadable" };
  }
  try {
    validateDiscoveryDocument(document, issuer);
    document = normalizeDiscoveryUrls(document, issuer, (url) => allowedUrl(url, env));
  } catch (error) {
    if (!(error instanceof DiscoveryError)) throw error;
    if (error.code === "issuer_mismatch") return { ok: false, problem: "issuer-mismatch" };
    return { ok: false, problem: "incomplete" };
  }
  // The endpoints this server will call, and the one people are sent to, on public addresses
  // only (this machine too, outside production). The plugin checks again, resolving DNS, before
  // each request; this refuses an internal address when the provider is added.
  const endpoints = [
    document.authorization_endpoint,
    document.token_endpoint,
    document.jwks_uri,
    document.userinfo_endpoint,
  ].filter((endpoint): endpoint is string => typeof endpoint === "string");
  if (!endpoints.every((endpoint) => publicEndpoint(endpoint, env))) {
    return { ok: false, problem: "private-address" };
  }

  return {
    ok: true,
    value: {
      issuer: document.issuer,
      discoveryEndpoint,
      authorizationEndpoint: document.authorization_endpoint,
      tokenEndpoint: document.token_endpoint,
      jwksEndpoint: document.jwks_uri,
      ...(document.userinfo_endpoint ? { userInfoEndpoint: document.userinfo_endpoint } : {}),
      tokenEndpointAuthentication: selectTokenEndpointAuthMethod(document),
      ...(document.scopes_supported ? { scopesSupported: document.scopes_supported } : {}),
    },
  };
}

/** A SAML identity provider's metadata XML, from its URL. The plugin parses it on registration. */
export async function fetchSamlMetadata(
  url: string,
  { env, fetchIdp = idpFetch(env) }: { env: Pick<ServerEnv, "isProduction">; fetchIdp?: IdpFetch },
): Promise<IdpDocumentResult<string>> {
  if (!allowedUrl(url, env)) return { ok: false, problem: "invalid-url" };
  const fetched = await fetchDocument(
    fetchIdp,
    url,
    "application/samlmetadata+xml, application/xml, text/xml",
    DEFAULT_MAX_SAML_METADATA_SIZE,
  );
  if (!fetched.ok) return fetched;
  const xml = fetched.value.trim();
  if (!xml.startsWith("<") || !/<(?:\w+:)?EntityDescriptor[\s>]/.test(xml)) {
    return { ok: false, problem: "unreadable" };
  }
  return { ok: true, value: xml };
}
