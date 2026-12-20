// A setup link from start to finish, through the real configuration: the organization's admin
// opens it once, proves a domain, adds their OpenID Connect provider (off), signs in through it
// as a test, turns it on and requires it. The IdP is a fake behind a stubbed fetch that signs
// real RS256 ID tokens.

import {
  createOrganization,
  createSetupLink,
  getOrganization,
  listOrganizationActions,
  type SetupTarget,
} from "@repo/db";
import { exportJWK, generateKeyPair, type JWK, SignJWT } from "jose";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { IdpFetch } from "@/shared/auth/idp-documents";
import { organizationDomainRecord } from "@/shared/auth/organization-domains";
import { hashSetupSecret, newSetupSecret } from "@/shared/auth/setup-links";
import { createHarness } from "@/shared/auth/test-harness";
import {
  addProvider,
  checkRecords,
  linkTarget,
  type SetupDeps,
  sessionTarget,
  setRequireSso,
  setupView,
  startTest,
  turnOn,
  useLink,
} from "./server/setup";

type Harness = Awaited<ReturnType<typeof createHarness>>;

const IDP = "https://login.acme.example";

const discovery: IdpFetch = async () =>
  Response.json({
    issuer: IDP,
    authorization_endpoint: `${IDP}/authorize`,
    token_endpoint: `${IDP}/token`,
    jwks_uri: `${IDP}/jwks`,
  });

describe("an organization's setup link", () => {
  const realFetch = globalThis.fetch;
  const txt = new Map<string, string[][]>();
  let h: Harness;
  let deps: SetupDeps;
  let organizationId: string;
  let otherOrganizationId: string;
  let target: SetupTarget;
  let signingKey: CryptoKey;
  let publicJwk: JWK;

  beforeAll(async () => {
    const keys = await generateKeyPair("RS256", { extractable: true });
    signingKey = keys.privateKey;
    publicJwk = { ...(await exportJWK(keys.publicKey)), kid: "key-1", alg: "RS256", use: "sig" };
    h = await createHarness({}, { resolveTxt: async (name) => txt.get(name) ?? [] });
    deps = {
      db: h.database,
      env: h.env,
      endPolicySessions: h.endPolicySessions,
      fetchIdp: discovery,
      resolveTxt: async (name) => txt.get(name) ?? [],
    };
    const acme = await createOrganization(h.database, {
      name: "Acme",
      createdByClient: "platform",
      domains: ["acme.example"],
    });
    const globex = await createOrganization(h.database, {
      name: "Globex",
      domains: ["globex.example"],
    });
    if (acme.status !== "created" || globex.status !== "created") throw new Error("not created");
    organizationId = acme.id;
    otherOrganizationId = globex.id;
  });

  beforeEach(() => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      const { origin, pathname } = new URL(url);
      if (origin !== IDP) return realFetch(input, init);
      if (pathname === "/jwks") return Response.json({ keys: [publicJwk] });
      if (pathname === "/token") {
        const idToken = await new SignJWT({
          email: "it@acme.example",
          email_verified: true,
          name: "IT",
        })
          .setProtectedHeader({ alg: "RS256", kid: "key-1" })
          .setIssuer(IDP)
          .setAudience("acme-client")
          .setSubject("it-1")
          .setIssuedAt()
          .setExpirationTime("5m")
          .sign(signingKey);
        return Response.json({
          access_token: "a",
          token_type: "Bearer",
          expires_in: 60,
          id_token: idToken,
        });
      }
      return new Response("not found", { status: 404 });
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("is used once, and becomes a setup session for its organization only", async () => {
    const token = newSetupSecret("nsl");
    await createSetupLink(h.database, {
      organizationId,
      tokenHash: hashSetupSecret(token),
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      createdByClient: "platform",
      actingUser: "ops-3",
    });
    // Another platform's, or none's, it isn't.
    expect(await linkTarget(h.database, token, "another")).toBeUndefined();
    expect(await useLink(h.database, token, null)).toBeUndefined();
    expect(await linkTarget(h.database, token, "platform")).toMatchObject({
      organizationName: "Acme",
    });
    const session = await useLink(h.database, token, "platform");
    expect(session?.secret).toMatch(/^nss_/);
    expect(await useLink(h.database, token, "platform")).toBeUndefined();
    expect(await linkTarget(h.database, token, "platform")).toBeUndefined();

    const found = await sessionTarget(h.database, session?.secret ?? "", "platform");
    if (!found) throw new Error("no session");
    target = found;
    expect(await sessionTarget(h.database, session?.secret ?? "", "another")).toBeUndefined();
    expect(await sessionTarget(h.database, "nss_guessed", "platform")).toBeUndefined();

    const view = await setupView(deps, target);
    expect(view).toMatchObject({
      organizationName: "Acme",
      requireSso: false,
      domains: [{ domain: "acme.example", verified: false }],
      providers: [],
      next: {
        providerId: "acme",
        redirectUri: `${h.env.betterAuthUrl}/api/auth/sso/callback/acme`,
      },
    });
  });

  it("adds one provider, off, and tests it only once a domain is proven", async () => {
    const view = await setupView(deps, target);
    const provider = {
      protocol: "oidc" as const,
      providerId: view.next.providerId,
      name: "Acme",
      issuer: IDP,
      clientId: "acme-client",
      clientSecret: "acme-secret",
    };
    // The id is the server's: one chosen in the form, such as another sign-in's, is refused.
    for (const providerId of ["credential", "google", "acme-other"]) {
      expect(await addProvider(deps, target, { ...provider, providerId })).toEqual({
        ok: false,
        problem: "id-taken",
      });
    }
    expect(await addProvider(deps, target, provider)).toEqual({ ok: true });
    expect(await addProvider(deps, target, { ...provider, providerId: "acme-2" })).toEqual({
      ok: false,
      problem: "one-provider",
    });
    expect((await setupView(deps, target)).providers).toMatchObject([
      { providerId: "acme", protocol: "oidc", on: false, signedIn: false },
    ]);

    const browser = h.browser("198.51.100.40");
    expect(await startTest(deps, target, browser.caller(), "acme")).toEqual({
      ok: false,
      problem: "not-verified",
    });
    const record = organizationDomainRecord(h.env.betterAuthSecret, organizationId, "acme.example");
    expect(await checkRecords(deps, target)).toEqual({ missing: ["acme.example"] });
    txt.set(record.name, [[record.value]]);
    expect(await checkRecords(deps, target)).toEqual({ missing: [] });

    // Off and untested, it signs nobody in, and can't be turned on or required.
    expect(await turnOn(deps, target, "acme")).toEqual({ ok: false, problem: "not-tested" });
    expect(await setRequireSso(deps, target, true)).toEqual({ ok: false, problem: "none-on" });
  });

  it("signs its admin in through it as a test, then turns it on and requires it", async () => {
    const browser = h.browser("198.51.100.41");
    const started = await startTest(deps, target, browser.caller(), "acme");
    if (!started.ok) throw new Error(started.problem);
    const state = new URL(started.url).searchParams.get("state") ?? "";
    const callback = await browser.request(
      "GET",
      `/api/auth/sso/callback/acme?code=idp-code&state=${encodeURIComponent(state)}`,
      { headers: { "sec-fetch-mode": "navigate", accept: "text/html" } },
    );
    expect(callback.headers.get("location")).toBe("/setup?tested=acme");
    expect((await setupView(deps, target)).providers).toMatchObject([
      { on: false, signedIn: true },
    ]);
    // The test's session ends with its window: it gives nobody a lasting session.
    const { rows } = await h.sql(
      "select s.expires_at <= p.test_until as within from sessions s join sso_providers p on p.provider_id = s.sso_provider_id where p.provider_id = 'acme'",
    );
    expect(rows).toEqual([{ within: true }]);
    // Using it doesn't stretch it to the usual week: Better Auth would, as it's near its end.
    expect((await browser.request("GET", "/api/auth/get-session")).status).toBe(200);
    const { rows: used } = await h.sql(
      "select s.expires_at <= p.test_until as within from sessions s join sso_providers p on p.provider_id = s.sso_provider_id where p.provider_id = 'acme'",
    );
    expect(used).toEqual([{ within: true }]);

    expect(await turnOn(deps, target, "acme")).toEqual({ ok: true });
    expect(await setRequireSso(deps, target, true)).toEqual({ ok: true });
    expect(await getOrganization(h.database, organizationId)).toMatchObject({
      requireSso: true,
      providers: [{ providerId: "acme", disabled: false }],
    });
    // Recorded as the platform's, with who asked for the link.
    const history = await listOrganizationActions(h.database, organizationId);
    expect(
      history.map(({ action, actorClientId, actingUser }) => [action, actorClientId, actingUser]),
    ).toEqual([
      ["organization.require_sso", "platform", "ops-3"],
      ["organization.provider_on", "platform", "ops-3"],
      ["organization.domains_verified", "platform", "ops-3"],
      ["organization.provider_add", "platform", "ops-3"],
    ]);
  });

  it("refuses a sign-in through a provider that's off once its test window has passed", async () => {
    await h.sql(
      "update sso_providers set disabled = true, test_until = now() - interval '1 minute'",
    );
    const browser = h.browser("198.51.100.42");
    const start = await browser.caller()({
      path: "/sign-in/sso",
      body: { providerId: "acme", callbackURL: "/setup", errorCallbackURL: "/setup" },
    });
    const state = new URL(String(start.ok && start.data.url)).searchParams.get("state") ?? "";
    const callback = await browser.request(
      "GET",
      `/api/auth/sso/callback/acme?code=idp-code&state=${encodeURIComponent(state)}`,
      { headers: { "sec-fetch-mode": "navigate", accept: "text/html" } },
    );
    expect(callback.headers.get("location")).toContain("error=sso_provider_disabled");
    await h.sql("update sso_providers set disabled = false, test_until = null");
  });

  it("leaves a provider the admins turned off, or added, to them", async () => {
    // On once, then turned off by an admin: the link can't turn it back on.
    await h.sql("update sso_providers set disabled = true where provider_id = 'acme'");
    const browser = h.browser("198.51.100.44");
    expect(await turnOn(deps, target, "acme")).toEqual({ ok: false, problem: "admins-own" });
    expect(await startTest(deps, target, browser.caller(), "acme")).toEqual({
      ok: false,
      problem: "admins-own",
    });
    expect((await setupView(deps, target)).providers).toMatchObject([
      { providerId: "acme", on: false, awaitsSetup: false },
    ]);
    await h.sql("update sso_providers set disabled = false where provider_id = 'acme'");
  });

  it("never touches another organization's provider", async () => {
    await h.sql(
      "insert into sso_providers (provider_id, issuer, domain, name, organization_id) values ('globex', 'https://globex.example', 'globex.example', 'Globex', $1)",
      [otherOrganizationId],
    );
    const browser = h.browser("198.51.100.43");
    expect(await turnOn(deps, target, "globex")).toEqual({ ok: false, problem: "not-yours" });
    expect(await startTest(deps, target, browser.caller(), "globex")).toEqual({
      ok: false,
      problem: "not-yours",
    });
  });
});
