// Company identity providers through the real createAuth() configuration: who may add one, and
// that a provider signs nobody in before its domain is verified.
import { beforeAll, describe, expect, it } from "vitest";
import { createHarness } from "./test-harness";

type Harness = Awaited<ReturnType<typeof createHarness>>;
type Browser = ReturnType<Harness["browser"]>;

const password = "correct horse battery staple";
const adminEmail = "admin@localtest.me";
const personEmail = "pat@localtest.me";

const oidcProvider = {
  providerId: "acme",
  issuer: "https://idp.acme.example",
  domain: "acme.example",
  name: "Acme",
  oidcConfig: {
    clientId: "acme-client",
    clientSecret: "acme-secret",
    skipDiscovery: true,
    authorizationEndpoint: "https://idp.acme.example/authorize",
    tokenEndpoint: "https://idp.acme.example/token",
    jwksEndpoint: "https://idp.acme.example/jwks",
  },
};

describe("single sign-on providers", () => {
  let h: Harness;
  let admin: Browser;
  let person: Browser;

  async function signedIn(email: string, clientIp: string): Promise<Browser> {
    await h.auth.api.signUpEmail({ body: { email, password, name: email.split("@")[0] ?? "" } });
    await h.sql("update users set email_verified = true where email = $1", [email]);
    const browser = h.browser(clientIp);
    const response = await browser.request("POST", "/api/auth/sign-in/email", {
      json: { email, password },
    });
    expect(response.status).toBe(200);
    return browser;
  }

  beforeAll(async () => {
    h = await createHarness();
    person = await signedIn(personEmail, "203.0.113.60");
    await h.auth.api.signUpEmail({ body: { email: adminEmail, password, name: "Admin" } });
    await h.sql("update users set role = 'admin', email_verified = true where email = $1", [
      adminEmail,
    ]);
    admin = h.browser("203.0.113.61");
    await admin.request("POST", "/api/auth/sign-in/email", {
      json: { email: adminEmail, password },
    });
  });

  it("lets only an admin add one", async () => {
    const refused = await person.request("POST", "/api/auth/sso/register", { json: oidcProvider });
    expect(refused.status).toBe(403);

    const added = await admin.request("POST", "/api/auth/sso/register", { json: oidcProvider });
    expect(added.status).toBe(200);
    expect(await added.json()).toMatchObject({ providerId: "acme", domainVerified: false });

    const { rows } = await h.sql(
      "select name, domain_verified, enforced, allow_sign_up from sso_providers",
    );
    expect(rows).toEqual([
      { name: "Acme", domain_verified: false, enforced: false, allow_sign_up: true },
    ]);
  });

  it("signs nobody in through it until its domain is verified", async () => {
    const response = await h.browser("203.0.113.62").request("POST", "/api/auth/sign-in/sso", {
      json: { email: "someone@acme.example", callbackURL: "/" },
    });
    expect(response.status).toBe(401);
    expect(await response.text()).not.toContain("idp.acme.example");
  });

  it("refuses a SAML provider signing with SHA-1", async () => {
    const response = await admin.request("POST", "/api/auth/sso/register", {
      json: {
        providerId: "legacy",
        issuer: `${h.env.betterAuthUrl}/api/auth/sso/saml2/sp/metadata?providerId=legacy`,
        domain: "legacy.example",
        name: "Legacy",
        samlConfig: {
          entryPoint: "https://idp.legacy.example/sso",
          cert: "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----",
          idpMetadata: { entityID: "https://idp.legacy.example" },
          signatureAlgorithm: "http://www.w3.org/2000/09/xmldsig#rsa-sha1",
        },
      },
    });
    expect(response.status).toBe(400);
    const { rows } = await h.sql("select provider_id from sso_providers order by provider_id");
    expect(rows).toEqual([{ provider_id: "acme" }]);
  });
});
