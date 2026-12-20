// The single sign-on admin screen's rules and server functions, against the real auth
// configuration (PGlite). The issuer and DNS are played by stubs.

import {
  createOrganization,
  getOrganization,
  getSsoProvider,
  listOrganizationActions,
  organizationOfProvider,
} from "@repo/db";
import { beforeAll, describe, expect, it } from "vitest";
import type { IdpFetch } from "@/shared/auth/idp-documents";
import {
  legacyProviderDomainRecord,
  organizationDomainRecord,
} from "@/shared/auth/organization-domains";
import { createHarness } from "@/shared/auth/test-harness";
import { createSamlIdp } from "@/shared/auth/test-saml-idp";
import { parseForm } from "@/shared/validation/field-errors";
import { AddOidcProviderSchema, domainList, ProviderSettingsSchema } from "./schemas/sso-provider";
import {
  addOidcProvider,
  addOrganizationProvider,
  addSamlProvider,
  deleteProvider,
  providerView,
  replaceSamlMetadata,
  rotateProviderSecret,
  type SsoAdminDeps,
  updateProviderDomains,
  updateProviderSettings,
  verifyProviderDomains,
} from "./server/providers";
import { certificateWarning, readSamlMetadata } from "./server/saml-metadata";

type Harness = Awaited<ReturnType<typeof createHarness>>;

const password = "correct horse battery staple";
const issuer = "https://login.acme.example";

const discovery: IdpFetch = async () =>
  Response.json({
    issuer,
    authorization_endpoint: `${issuer}/authorize`,
    token_endpoint: `${issuer}/token`,
    jwks_uri: `${issuer}/jwks`,
    token_endpoint_auth_methods_supported: ["client_secret_post"],
  });

describe("the provider forms' rules", () => {
  it("reads domains however they're separated, and refuses free mail", () => {
    expect(domainList(" Acme.example, @acme.test\nacme.example ")).toEqual([
      "acme.example",
      "acme.test",
    ]);
    const add = (domains: string) =>
      parseForm(AddOidcProviderSchema, {
        name: "Acme",
        issuer,
        clientId: "id",
        clientSecret: "secret",
        domains,
      });
    expect(add("acme.example")).toMatchObject({ ok: true });
    expect(add("gmail.com")).toMatchObject({ ok: false, errors: { domains: expect.any(String) } });
    expect(add("not a domain")).toMatchObject({ ok: false });
    expect(add("")).toMatchObject({ ok: false });
  });

  it("reads the settings' checkboxes", () => {
    expect(
      parseForm(ProviderSettingsSchema, { providerId: "acme", name: "Acme", enforced: "on" }),
    ).toEqual({
      ok: true,
      value: {
        providerId: "acme",
        name: "Acme",
        enabled: false,
        enforced: true,
        requireTwoFactor: false,
        allowSignUp: false,
      },
    });
  });
});

describe("managing providers", () => {
  let h: Harness;
  let deps: SsoAdminDeps;
  const txt = new Map<string, string[][]>();

  beforeAll(async () => {
    h = await createHarness();
    const email = "admin@localtest.me";
    await h.auth.api.signUpEmail({ body: { email, password, name: "Admin" } });
    await h.sql("update users set role = 'admin', email_verified = true where email = $1", [email]);
    const admin = h.browser("203.0.113.90");
    await admin.request("POST", "/api/auth/sign-in/email", { json: { email, password } });
    deps = {
      call: admin.caller(),
      db: h.database,
      env: h.env,
      endPolicySessions: h.endPolicySessions,
      fetchIdp: discovery,
      resolveTxt: async (name) => txt.get(name) ?? [],
    };
  });

  const input = {
    name: "Acme",
    issuer,
    clientId: "acme-client",
    clientSecret: "first-secret",
    domains: ["acme.example", "acme.test"],
  };

  it("adds an OpenID Connect provider from its issuer's discovery document", async () => {
    expect(await addOidcProvider(deps, input)).toEqual({ ok: true, providerId: "acme" });
    const { rows } = await h.sql(
      "select provider_id, issuer, domain, domain_verified, oidc_config from sso_providers",
    );
    expect(rows).toMatchObject([
      {
        provider_id: "acme",
        issuer,
        domain: "acme.example,acme.test",
        domain_verified: false,
      },
    ]);
    expect(JSON.parse((rows[0] as { oidc_config: string }).oidc_config)).toMatchObject({
      clientId: "acme-client",
      tokenEndpoint: `${issuer}/token`,
      tokenEndpointAuthentication: "client_secret_post",
      pkce: true,
    });

    expect(await addOidcProvider(deps, { ...input, domains: ["acme.test"] })).toEqual({
      ok: false,
      problem: "domain-taken",
    });
    expect(await addOidcProvider(deps, { ...input, domains: ["acme2.example"] })).toEqual({
      ok: true,
      providerId: "acme-2",
    });
    expect(
      await addOidcProvider(
        { ...deps, fetchIdp: async () => new Response("no", { status: 404 }) },
        { ...input, domains: ["other.example"] },
      ),
    ).toEqual({ ok: false, problem: "issuer-refused" });
  });

  it("gives the provider an organization of its own, with its domains", async () => {
    const organizationId = await organizationOfProvider(h.database, "acme");
    expect(await getOrganization(h.database, organizationId ?? "")).toMatchObject({
      name: "Acme",
      createdByClient: null,
      domains: [
        { domain: "acme.example", verified: false },
        { domain: "acme.test", verified: false },
      ],
      providers: [{ providerId: "acme" }],
    });
  });

  it("verifies each domain once its TXT record is there", async () => {
    const organizationId = (await organizationOfProvider(h.database, "acme")) ?? "";
    const first = organizationDomainRecord(h.env.betterAuthSecret, organizationId, "acme.example");
    expect(first.name).toBe("_next-identity.acme.example");
    txt.set(first.name, [[first.value]]);
    expect(await verifyProviderDomains(deps, "acme")).toEqual({
      ok: true,
      missing: ["acme.test"],
    });
    // The verified one signs people in already; the other waits for its record.
    const { rows: one } = await h.sql(
      "select domain, domain_verified from sso_providers where provider_id = 'acme'",
    );
    expect(one).toEqual([{ domain: "acme.example", domain_verified: true }]);

    const second = organizationDomainRecord(h.env.betterAuthSecret, organizationId, "acme.test");
    // A long record comes back in pieces.
    txt.set(second.name, [["v=spf1 -all"], [second.value.slice(0, 10), second.value.slice(10)]]);
    expect(await verifyProviderDomains(deps, "acme")).toEqual({ ok: true, missing: [] });
    const { rows } = await h.sql(
      "select domain, domain_verified from sso_providers where provider_id = 'acme'",
    );
    expect(rows).toEqual([{ domain: "acme.example,acme.test", domain_verified: true }]);
  });

  it("still accepts the record a domain was verified with before organizations", async () => {
    const organizationId = (await organizationOfProvider(h.database, "acme")) ?? "";
    await h.sql("update organization_domains set verified_at = null, legacy_provider_id = 'acme'");
    const old = legacyProviderDomainRecord(h.env.betterAuthSecret, "acme", "acme.example");
    expect(old.name).toBe("_next-identity-sso.acme.example");
    txt.set(old.name, [[old.value]]);
    // The record another organization would make for it doesn't count.
    txt.set("_next-identity.acme.test", [["next-identity-domain=someone-else"]]);
    txt.delete(organizationDomainRecord(h.env.betterAuthSecret, organizationId, "acme.test").name);
    expect(await verifyProviderDomains(deps, "acme")).toEqual({ ok: true, missing: ["acme.test"] });
  });

  it("keeps verified domains when the list changes, and refuses another provider's", async () => {
    expect(await updateProviderDomains(deps, "acme-2", ["acme.example"])).toEqual({
      ok: false,
      problem: "domain-taken",
    });
    expect(await updateProviderDomains(deps, "acme-2", ["acme2.example", "acme2.test"])).toEqual({
      ok: true,
    });
    const { rows } = await h.sql(
      "select domain, domain_verified from sso_providers where provider_id = 'acme-2'",
    );
    expect(rows).toEqual([{ domain: "acme2.example,acme2.test", domain_verified: false }]);

    // acme.example stays verified when acme.dev joins it; acme.dev needs its record.
    expect(await updateProviderDomains(deps, "acme", ["acme.example", "acme.dev"])).toEqual({
      ok: true,
    });
    const { rows: acme } = await h.sql(
      "select domain, domain_verified from sso_providers where provider_id = 'acme'",
    );
    expect(acme).toEqual([{ domain: "acme.example", domain_verified: true }]);
  });

  it("ends the provider's sessions when it's disabled", async () => {
    const { rows: users } = await h.sql(
      "insert into users (email, name) values ('pat@acme.example', 'Pat') returning id",
    );
    const userId = (users[0] as { id: string }).id;
    await h.sql(
      "insert into sessions (token, user_id, expires_at, sso_provider_id) values ('t1', $1, now() + interval '1 day', 'acme'), ('t2', $1, now() + interval '1 day', null)",
      [userId],
    );
    const { rows: admins } = await h.sql("select id from users where role = 'admin' limit 1");
    const actorUserId = (admins[0] as { id: string }).id;
    expect(
      await updateProviderSettings(
        { ...deps, actorUserId },
        {
          providerId: "acme",
          name: "Acme Corp",
          enabled: false,
          enforced: true,
          requireTwoFactor: true,
          allowSignUp: false,
        },
      ),
    ).toEqual({ ok: true });
    // Its own session ends with the provider, and the other one with the organization now
    // requiring two-factor, which Pat doesn't have.
    const { rows } = await h.sql("select token from sessions where user_id = $1", [userId]);
    expect(rows).toEqual([]);
    const { rows: provider } = await h.sql(
      "select name, disabled, enforced, allow_sign_up from sso_providers where provider_id = 'acme'",
    );
    expect(provider).toEqual([
      { name: "Acme Corp", disabled: true, enforced: true, allow_sign_up: false },
    ]);
    // Both requirements are the organization's, recorded in its history.
    const organizationId = (await organizationOfProvider(h.database, "acme")) ?? "";
    expect(await getOrganization(h.database, organizationId)).toMatchObject({
      requireSso: true,
      requireTwoFactor: true,
    });
    expect(await listOrganizationActions(h.database, organizationId)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ action: "organization.require_sso", detail: "on" }),
        expect.objectContaining({ action: "organization.require_two_factor", detail: "on" }),
      ]),
    );
  });

  it("leaves a platform organization's requirements to the platform", async () => {
    const { rows: admins } = await h.sql("select id from users where role = 'admin' limit 1");
    const actorUserId = (admins[0] as { id: string }).id;
    const organizationId = (await organizationOfProvider(h.database, "acme-2")) ?? "";
    await h.sql("update organizations set created_by_client = 'platform' where id = $1", [
      organizationId,
    ]);
    const settings = { providerId: "acme-2", name: "Acme 2", enabled: true, allowSignUp: true };
    expect(
      await updateProviderSettings(
        { ...deps, actorUserId },
        { ...settings, enforced: true, requireTwoFactor: true },
      ),
    ).toEqual({ ok: true });
    expect(await getOrganization(h.database, organizationId)).toMatchObject({
      requireSso: false,
      requireTwoFactor: false,
    });
    const provider = await getSsoProvider(h.database, "acme-2");
    if (!provider) throw new Error("no provider");
    const view = providerView(deps, provider, await getOrganization(h.database, organizationId));
    expect(view.organization).toEqual({ name: expect.any(String), fromPlatform: true });
  });

  it("replaces the client secret, keeping the rest", async () => {
    expect(await rotateProviderSecret(deps, "acme", "second-secret")).toEqual({ ok: true });
    const { rows } = await h.sql(
      "select oidc_config from sso_providers where provider_id = 'acme'",
    );
    expect(JSON.parse((rows[0] as { oidc_config: string }).oidc_config)).toMatchObject({
      clientId: "acme-client",
      clientSecret: "second-secret",
    });
  });

  it("deletes a provider only once its name is typed", async () => {
    expect(await deleteProvider(deps, "acme", "Acme")).toEqual({
      ok: false,
      problem: "confirmation",
    });
    expect(await deleteProvider(deps, "acme", " acme corp ")).toEqual({ ok: true });
    expect(await deleteProvider(deps, "acme", "Acme Corp")).toEqual({
      ok: false,
      problem: "not-found",
    });
    const { rows } = await h.sql("select provider_id from sso_providers");
    expect(rows).toEqual([{ provider_id: "acme-2" }]);
  });
});

describe("SAML providers", () => {
  let h: Harness;
  let deps: SsoAdminDeps;
  const IDP = "https://idp.globex.example";

  beforeAll(async () => {
    h = await createHarness();
    const email = "admin@localtest.me";
    await h.auth.api.signUpEmail({ body: { email, password, name: "Admin" } });
    await h.sql("update users set role = 'admin', email_verified = true where email = $1", [email]);
    const admin = h.browser("203.0.113.91");
    await admin.request("POST", "/api/auth/sign-in/email", { json: { email, password } });
    deps = {
      call: admin.caller(),
      db: h.database,
      env: h.env,
      endPolicySessions: h.endPolicySessions,
    };
  });

  it("reads an identity provider's metadata, and refuses what isn't usable", async () => {
    const { metadata } = await createSamlIdp({ entityId: IDP, ssoUrl: `${IDP}/sso` });
    const read = readSamlMetadata(metadata);
    expect(read).toMatchObject({ ok: true, value: { entityId: IDP, ssoUrl: `${IDP}/sso` } });
    expect(readSamlMetadata("<html>not metadata</html>")).toEqual({
      ok: false,
      problem: "metadata-unreadable",
    });
    expect(
      readSamlMetadata(
        metadata.replace(
          "urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect",
          "urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST",
        ),
      ),
    ).toEqual({ ok: false, problem: "metadata-no-redirect" });
  });

  it("warns as the newest certificate nears its end", () => {
    const now = new Date("2027-01-01T00:00:00Z");
    const days = (n: number) => new Date(now.getTime() + n * 86_400_000);
    expect(certificateWarning([days(90)], now)).toBeUndefined();
    expect(certificateWarning([days(-5), days(20)], now)).toBe("soon");
    expect(certificateWarning([days(-5), days(90)], now)).toBeUndefined();
    expect(certificateWarning([days(-1)], now)).toBe("expired");
  });

  it("adds a provider from its metadata URL, and shows what its IdP needs", async () => {
    const { metadata } = await createSamlIdp({ entityId: IDP, ssoUrl: `${IDP}/sso` });
    const fetched: string[] = [];
    const fromUrl: SsoAdminDeps = {
      ...deps,
      fetchIdp: async (url) => {
        fetched.push(url);
        return new Response(metadata);
      },
    };
    expect(
      await addSamlProvider(fromUrl, {
        name: "Globex",
        metadataUrl: `${IDP}/metadata`,
        metadataXml: "",
        domains: ["globex.example"],
      }),
    ).toEqual({ ok: true, providerId: "globex" });
    expect(fetched).toEqual([`${IDP}/metadata`]);
    expect(
      await addSamlProvider(deps, {
        name: "Nothing",
        metadataUrl: "",
        metadataXml: "",
        domains: ["nothing.example"],
      }),
    ).toEqual({ ok: false, problem: "metadata-missing" });

    const provider = await getSsoProvider(h.database, "globex");
    if (!provider) throw new Error("no provider");
    const view = providerView(deps, provider, undefined);
    expect(view.oidc).toBeUndefined();
    expect(view.saml).toMatchObject({
      acsUrl: `${h.env.betterAuthUrl}/api/auth/sso/saml2/sp/acs/globex`,
      entityId: `${h.env.betterAuthUrl}/api/auth/sso/saml2/sp/metadata?providerId=globex`,
      idpEntityId: IDP,
      certificateWarning: undefined,
    });
  });

  it("replaces the metadata with the same provider's, but not another's", async () => {
    const rotated = await createSamlIdp({ entityId: IDP, ssoUrl: `${IDP}/sso2` });
    expect(
      await replaceSamlMetadata(deps, "globex", { metadataUrl: "", metadataXml: rotated.metadata }),
    ).toEqual({ ok: true });
    const { rows } = await h.sql(
      "select saml_config from sso_providers where provider_id = 'globex'",
    );
    const config = JSON.parse((rows[0] as { saml_config: string }).saml_config);
    expect(config.entryPoint).toBe(`${IDP}/sso2`);
    expect(config.idpMetadata.metadata).toBe(rotated.metadata);
    expect(config.wantAssertionsSigned).toBe(true);
    expect(config.authnRequestsSigned).toBeUndefined();

    // The IdP starts asking for signed requests: the provider gets a key of its own.
    const strict = await createSamlIdp({
      entityId: IDP,
      ssoUrl: `${IDP}/sso2`,
      signedRequests: true,
    });
    expect(
      await replaceSamlMetadata(deps, "globex", { metadataUrl: "", metadataXml: strict.metadata }),
    ).toEqual({ ok: true });
    const provider = await getSsoProvider(h.database, "globex");
    if (!provider) throw new Error("no provider");
    expect(JSON.parse(provider.samlConfig ?? "{}")).toMatchObject({
      authnRequestsSigned: true,
      privateKey: expect.stringContaining("BEGIN PRIVATE KEY"),
    });
    expect(providerView(deps, provider, undefined).saml?.requestSigningCertificate).toContain(
      "BEGIN CERTIFICATE",
    );

    const other = await createSamlIdp({
      entityId: "https://evil.example",
      ssoUrl: "https://evil.example/sso",
    });
    expect(
      await replaceSamlMetadata(deps, "globex", { metadataUrl: "", metadataXml: other.metadata }),
    ).toEqual({ ok: false, problem: "metadata-other-idp" });
  });
});

describe("a provider added from a setup link", () => {
  // The setup page can't call the plugin's registration (only admins may), so it writes the row
  // itself: these hold that row to the one the plugin writes for the same provider.
  let h: Harness;
  let deps: SsoAdminDeps;
  let organizationId: string;

  beforeAll(async () => {
    h = await createHarness();
    const email = "admin@localtest.me";
    await h.auth.api.signUpEmail({ body: { email, password, name: "Admin" } });
    await h.sql("update users set role = 'admin', email_verified = true where email = $1", [email]);
    const admin = h.browser("203.0.113.91");
    await admin.request("POST", "/api/auth/sign-in/email", { json: { email, password } });
    deps = {
      call: admin.caller(),
      db: h.database,
      env: h.env,
      endPolicySessions: h.endPolicySessions,
      fetchIdp: discovery,
    };
    const made = await createOrganization(h.database, {
      name: "Setup",
      createdByClient: "platform",
      domains: ["setup.example"],
    });
    if (made.status !== "created") throw new Error(made.status);
    organizationId = made.id;
  });

  async function stored(providerId: string) {
    const { rows } = await h.sql(
      "select issuer, oidc_config, saml_config, disabled, user_id, organization_id from sso_providers where provider_id = $1",
      [providerId],
    );
    const row = rows[0] as {
      issuer: string;
      oidc_config: string | null;
      saml_config: string | null;
      disabled: boolean;
      user_id: string | null;
      organization_id: string | null;
    };
    return {
      ...row,
      oidc_config: row.oidc_config ? (JSON.parse(row.oidc_config) as unknown) : null,
      saml_config: row.saml_config ? (JSON.parse(row.saml_config) as unknown) : null,
    };
  }

  it("stores an OpenID Connect provider as the plugin does, off, for its organization", async () => {
    const credentials = { issuer, clientId: "acme-client", clientSecret: "first-secret" };
    await addOidcProvider(deps, { ...credentials, name: "By plugin", domains: ["plugin.example"] });
    expect(
      await addOrganizationProvider(deps, organizationId, {
        protocol: "oidc",
        providerId: "by-setup",
        name: "By setup",
        ...credentials,
      }),
    ).toEqual({ ok: true, providerId: "by-setup" });

    const byPlugin = await stored("by-plugin");
    const bySetup = await stored("by-setup");
    expect(bySetup.issuer).toBe(byPlugin.issuer);
    expect(bySetup.oidc_config).toEqual(byPlugin.oidc_config);
    expect(bySetup).toMatchObject({
      disabled: true,
      user_id: null,
      organization_id: organizationId,
    });

    expect(
      await addOrganizationProvider(deps, organizationId, {
        protocol: "oidc",
        providerId: "by-setup",
        name: "Again",
        ...credentials,
      }),
    ).toEqual({ ok: false, problem: "id-taken" });
  });

  it("stores a SAML provider as the plugin does", async () => {
    const IDP = "https://idp.setup.example";
    const { metadata } = await createSamlIdp({ entityId: IDP, ssoUrl: `${IDP}/sso` });
    const source = { metadataUrl: "", metadataXml: metadata };
    await addSamlProvider(deps, {
      name: "Plugin SAML",
      domains: ["plugin-saml.example"],
      ...source,
    });
    await addOrganizationProvider(deps, organizationId, {
      protocol: "saml",
      providerId: "setup-saml",
      name: "Setup SAML",
      ...source,
    });
    // Its entity ID carries its own id; everything else is the same.
    const byPlugin = await stored("plugin-saml");
    const bySetup = await stored("setup-saml");
    expect(JSON.stringify(bySetup.saml_config).replaceAll("setup-saml", "plugin-saml")).toBe(
      JSON.stringify(byPlugin.saml_config),
    );
    expect(bySetup.issuer).toBe(byPlugin.issuer.replace("plugin-saml", "setup-saml"));
  });
});
