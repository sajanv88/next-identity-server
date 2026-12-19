import { describe, expect, it } from "vitest";
import { discoverOidcIdp, fetchSamlMetadata, type IdpFetch, idpFetch } from "./idp-documents";

const issuer = "https://idp.acme.example";
const production = { isProduction: true };
const development = { isProduction: false };

function discovery(overrides: Record<string, unknown> = {}) {
  return {
    issuer,
    authorization_endpoint: `${issuer}/authorize`,
    token_endpoint: `${issuer}/token`,
    jwks_uri: `${issuer}/jwks`,
    userinfo_endpoint: `${issuer}/userinfo`,
    token_endpoint_auth_methods_supported: ["client_secret_post"],
    scopes_supported: ["openid", "email", "profile"],
    ...overrides,
  };
}

/** One answer for every URL, and the URLs asked for. */
function serving(answer: () => Response) {
  const asked: string[] = [];
  const fetchIdp: IdpFetch = async (url) => {
    asked.push(url);
    return answer();
  };
  return { asked, fetchIdp };
}

const metadataXml = `<?xml version="1.0"?>
<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" entityID="${issuer}">
  <md:IDPSSODescriptor protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol"/>
</md:EntityDescriptor>`;

describe("discoverOidcIdp", () => {
  it("reads the endpoints from the issuer's discovery document", async () => {
    const { asked, fetchIdp } = serving(() => Response.json(discovery()));
    const found = await discoverOidcIdp(issuer, { env: production, fetchIdp });
    expect(asked).toEqual([`${issuer}/.well-known/openid-configuration`]);
    expect(found).toEqual({
      ok: true,
      value: {
        issuer,
        discoveryEndpoint: `${issuer}/.well-known/openid-configuration`,
        authorizationEndpoint: `${issuer}/authorize`,
        tokenEndpoint: `${issuer}/token`,
        jwksEndpoint: `${issuer}/jwks`,
        userInfoEndpoint: `${issuer}/userinfo`,
        tokenEndpointAuthentication: "client_secret_post",
        scopesSupported: ["openid", "email", "profile"],
      },
    });
  });

  it.each([
    [
      "another issuer",
      () => Response.json(discovery({ issuer: "https://evil.example" })),
      "issuer-mismatch",
    ],
    [
      "no token endpoint",
      () => Response.json(discovery({ token_endpoint: undefined })),
      "incomplete",
    ],
    [
      "an http endpoint",
      () => Response.json(discovery({ jwks_uri: "http://idp.acme.example/jwks" })),
      "incomplete",
    ],
    ["not JSON", () => new Response("<html>"), "unreadable"],
    [
      "a redirect",
      () => new Response(null, { status: 302, headers: { location: "https://x.example" } }),
      "refused",
    ],
    ["an error", () => new Response("down", { status: 503 }), "refused"],
    ["a huge document", () => new Response("x".repeat(70 * 1024)), "too-large"],
  ] as const)("refuses %s", async (_, answer, problem) => {
    const { fetchIdp } = serving(answer);
    expect(await discoverOidcIdp(issuer, { env: production, fetchIdp })).toEqual({
      ok: false,
      problem,
    });
  });

  it("refuses an issuer that isn't https, but takes this machine's outside production", async () => {
    const keycloak = "http://localhost:8080/realms/acme";
    const { asked, fetchIdp } = serving(() =>
      Response.json(
        discovery({
          issuer: keycloak,
          authorization_endpoint: `${keycloak}/protocol/openid-connect/auth`,
          token_endpoint: `${keycloak}/protocol/openid-connect/token`,
          jwks_uri: `${keycloak}/protocol/openid-connect/certs`,
          userinfo_endpoint: undefined,
        }),
      ),
    );
    expect(
      await discoverOidcIdp("http://idp.acme.example", { env: development, fetchIdp }),
    ).toEqual({ ok: false, problem: "invalid-url" });
    expect(await discoverOidcIdp(keycloak, { env: production, fetchIdp })).toEqual({
      ok: false,
      problem: "invalid-url",
    });
    expect(asked).toEqual([]);

    const local = await discoverOidcIdp(keycloak, { env: development, fetchIdp });
    expect(local).toMatchObject({
      ok: true,
      value: { issuer: keycloak, tokenEndpoint: `${keycloak}/protocol/openid-connect/token` },
    });
  });

  it("never reaches a private address in production", async () => {
    const found = await discoverOidcIdp("https://127.0.0.1", {
      env: production,
      fetchIdp: idpFetch(production),
    });
    expect(found).toEqual({ ok: false, problem: "unreachable" });
  });

  it("refuses a public document that points this server at an internal address", async () => {
    for (const endpoint of [
      { token_endpoint: "https://10.0.0.5/token" },
      { jwks_uri: "https://169.254.169.254/latest/meta-data" },
      { userinfo_endpoint: "https://[::1]/userinfo" },
      { authorization_endpoint: "https://192.168.1.10/authorize" },
    ]) {
      const { fetchIdp } = serving(() => Response.json(discovery(endpoint)));
      expect(await discoverOidcIdp(issuer, { env: production, fetchIdp })).toEqual({
        ok: false,
        problem: "private-address",
      });
    }
  });
});

describe("fetchSamlMetadata", () => {
  it("returns the provider's metadata XML", async () => {
    const { fetchIdp } = serving(() => new Response(metadataXml));
    expect(await fetchSamlMetadata(`${issuer}/metadata`, { env: production, fetchIdp })).toEqual({
      ok: true,
      value: metadataXml,
    });
  });

  it("refuses what isn't SAML metadata, or is too large", async () => {
    const html = serving(() => new Response("<html><body>Sign in</body></html>"));
    expect(
      await fetchSamlMetadata(`${issuer}/metadata`, { env: production, fetchIdp: html.fetchIdp }),
    ).toEqual({ ok: false, problem: "unreadable" });

    const huge = serving(() => new Response(`${metadataXml}${" ".repeat(110 * 1024)}`));
    expect(
      await fetchSamlMetadata(`${issuer}/metadata`, { env: production, fetchIdp: huge.fetchIdp }),
    ).toEqual({ ok: false, problem: "too-large" });
  });
});
