// The single sign-on admin screen's rules and server functions, against the real auth
// configuration (PGlite). The issuer and DNS are played by stubs.
import { beforeAll, describe, expect, it } from "vitest";
import type { IdpFetch } from "@/shared/auth/idp-documents";
import { createHarness } from "@/shared/auth/test-harness";
import { parseForm } from "@/shared/validation/field-errors";
import { AddOidcProviderSchema, domainList, ProviderSettingsSchema } from "./schemas/sso-provider";
import {
  addOidcProvider,
  deleteProvider,
  domainRecord,
  rotateProviderSecret,
  type SsoAdminDeps,
  updateProviderDomains,
  updateProviderSettings,
  verifyProviderDomains,
} from "./server/providers";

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

  it("verifies the domains only once every one has its TXT record", async () => {
    const first = domainRecord(h.env.betterAuthSecret, "acme", "acme.example");
    expect(first.name).toBe("_next-identity-sso.acme.example");
    txt.set(first.name, [[first.value]]);
    expect(await verifyProviderDomains(deps, "acme")).toEqual({
      ok: true,
      missing: ["acme.test"],
    });

    const second = domainRecord(h.env.betterAuthSecret, "acme", "acme.test");
    // A long record comes back in pieces.
    txt.set(second.name, [["v=spf1 -all"], [second.value.slice(0, 10), second.value.slice(10)]]);
    expect(await verifyProviderDomains(deps, "acme")).toEqual({ ok: true, missing: [] });
    const { rows } = await h.sql(
      "select domain_verified from sso_providers where provider_id = 'acme'",
    );
    expect(rows).toEqual([{ domain_verified: true }]);
  });

  it("unverifies changed domains, and refuses another provider's", async () => {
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
    expect(
      await updateProviderSettings(deps, {
        providerId: "acme",
        name: "Acme Corp",
        enabled: false,
        enforced: true,
        allowSignUp: false,
      }),
    ).toEqual({ ok: true });
    const { rows } = await h.sql("select token from sessions where user_id = $1", [userId]);
    expect(rows).toEqual([{ token: "t2" }]);
    const { rows: provider } = await h.sql(
      "select name, disabled, enforced, allow_sign_up from sso_providers where provider_id = 'acme'",
    );
    expect(provider).toEqual([
      { name: "Acme Corp", disabled: true, enforced: true, allow_sign_up: false },
    ]);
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
