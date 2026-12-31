// Company identity providers through the real createAuth() configuration: who may add one, who
// signs in through one, and what it changes for everyone at its domain. The provider is played
// by a fake behind a stubbed fetch that signs real RS256 ID tokens.
import { createHash, randomBytes } from "node:crypto";
import { decodeJwt, exportJWK, generateKeyPair, type JWK, SignJWT } from "jose";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SSO_REQUIRED } from "./auth-errors";
import { oidcClientDefaults } from "./oidc-client-defaults";
import { END_SSO_SESSIONS_PATH, SSO_REFUSALS, stepUpMet } from "./single-sign-on";
import { APP_ORIGIN, BASE_URL, createHarness } from "./test-harness";

type Harness = Awaited<ReturnType<typeof createHarness>>;
type Browser = ReturnType<Harness["browser"]>;

const password = "correct horse battery staple";
const adminEmail = "admin@localtest.me";
const personEmail = "pat@localtest.me";

const IDP = "https://idp.acme.example";
// https on a public name: the OAuth plugin sends logout tokens nowhere else.
const LOGOUT_URI = "https://app.localtest.me/api/auth/backchannel-logout";

/** Who the provider says signs in next. */
type Person = {
  sub: string;
  email: string;
  email_verified: boolean;
  name: string;
  auth_time?: number;
};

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
  const realFetch = globalThis.fetch;
  let h: Harness;
  let admin: Browser;
  let person: Browser;
  let signingKey: CryptoKey;
  let publicJwk: JWK;
  let next: Person;
  let nextIp = 70;
  /** Logout tokens the OAuth plugin sent to apps. */
  let delivered: string[] = [];

  beforeEach(() => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      const { origin, pathname } = new URL(url);
      if (url === LOGOUT_URI) {
        delivered.push(new URLSearchParams(String(init?.body ?? "")).get("logout_token") ?? "");
        return new Response(null, { status: 200 });
      }
      if (origin !== IDP) return realFetch(input, init);
      if (pathname === "/jwks") return Response.json({ keys: [publicJwk] });
      if (pathname === "/token") {
        const idToken = await new SignJWT({ ...next })
          .setProtectedHeader({ alg: "RS256", kid: "key-1" })
          .setIssuer(IDP)
          .setAudience("acme-client")
          .setSubject(next.sub)
          .setIssuedAt()
          .setExpirationTime("5m")
          .sign(signingKey);
        return Response.json({
          access_token: "idp-access-token",
          token_type: "Bearer",
          expires_in: 3600,
          id_token: idToken,
        });
      }
      return new Response("not found", { status: 404 });
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /**
   * The login page's action, then the provider sending the browser back with a code. Started
   * from the provider's id, the IdP may answer with any address: the attacker's way in.
   */
  async function signInThroughAcme(
    who: Person,
    browser = h.browser(`198.51.100.${nextIp++}`),
    oauthQuery?: string,
    startWith: "email" | "provider" | "domain" = "email",
  ) {
    next = who;
    const start = await browser.caller()({
      path: "/sign-in/sso",
      body: {
        ...(startWith === "email"
          ? { email: who.email }
          : startWith === "domain"
            ? { domain: "acme.example" }
            : { providerId: "acme" }),
        callbackURL: "/account/security",
        errorCallbackURL: "/login",
      },
      oauthQuery,
    });
    expect(start.ok).toBe(true);
    const authorizeUrl = new URL(String(start.ok && start.data.url));
    const state = authorizeUrl.searchParams.get("state") ?? "";
    const callback = await browser.request(
      "GET",
      `/api/auth/sso/callback/acme?code=idp-code&state=${encodeURIComponent(state)}`,
      { headers: { "sec-fetch-mode": "navigate", accept: "text/html" } },
    );
    return { browser, authorizeUrl, location: callback.headers.get("location") ?? "" };
  }

  /** An app's sign-in with these parameters, as /login receives it: its signed query. */
  async function appSignIn(extra: Record<string, string>, browser: Browser) {
    const cookie = [...admin.jar].map(([name, value]) => `${name}=${value}`).join("; ");
    const client = await h.auth.api.adminCreateOAuthClient({
      body: {
        client_name: "Step-up app",
        redirect_uris: [`${APP_ORIGIN}/oidc/callback`],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code"],
        response_types: ["code"],
        require_pkce: true,
      },
      headers: new Headers({ cookie }),
    });
    const query = new URLSearchParams({
      response_type: "code",
      client_id: client.client_id,
      redirect_uri: `${APP_ORIGIN}/oidc/callback`,
      scope: "openid email",
      state: "app-state",
      code_challenge: createHash("sha256").update(randomBytes(32)).digest("base64url"),
      code_challenge_method: "S256",
      ...extra,
    });
    const authorize = await browser.request("GET", `/api/auth/oauth2/authorize?${query}`);
    const login = new URL(authorize.headers.get("location") ?? "", BASE_URL);
    expect(login.pathname).toBe("/login");
    return login.search.slice(1);
  }

  /** Signs in through Acme for an app that asked for `extra`, the provider saying `authTime`. */
  async function stepUp(
    extra: Record<string, string>,
    authTime: number | undefined,
    startWith: "provider" | "domain" = "provider",
  ) {
    const browser = h.browser(`198.51.100.${nextIp++}`);
    const query = await appSignIn(extra, browser);
    const who = authTime === undefined ? ada : { ...ada, auth_time: authTime };
    const result = await signInThroughAcme(who, browser, query, startWith);
    const landed = new URL(result.location, BASE_URL);
    return {
      asked: {
        prompt: result.authorizeUrl.searchParams.get("prompt"),
        maxAge: result.authorizeUrl.searchParams.get("max_age"),
      },
      landed: landed.pathname,
      error: landed.searchParams.get("error"),
    };
  }

  async function passwordSignIn(email: string) {
    return h.browser(`198.51.100.${nextIp++}`).request("POST", "/api/auth/sign-in/email", {
      json: { email, password },
    });
  }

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
    const keys = await generateKeyPair("RS256", { extractable: true });
    signingKey = keys.privateKey;
    publicJwk = { ...(await exportJWK(keys.publicKey)), kid: "key-1", alg: "RS256", use: "sig" };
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

  const ada: Person = {
    sub: "ada-at-acme",
    email: "ada@acme.example",
    email_verified: false,
    name: "Ada Lovelace",
  };

  it("signs a new person in once the domain is verified, their email confirmed", async () => {
    await h.sql("update sso_providers set domain_verified = true where provider_id = 'acme'");
    const { browser, location } = await signInThroughAcme(ada);
    expect(location).toBe("/account/security");

    const { rows } = await h.sql(
      "select u.email_verified, s.sso_provider_id, s.auth_methods from users u join sessions s on s.user_id = u.id where u.email = $1",
      [ada.email],
    );
    expect(rows).toEqual([{ email_verified: true, sso_provider_id: "acme", auth_methods: "fed" }]);
    const session = await browser.request("GET", "/api/auth/get-session");
    expect(await session.json()).toMatchObject({ session: { ssoProviderId: "acme" } });
  });

  it("creates no account when the provider may not, and signs nobody in while it's disabled", async () => {
    await h.sql("update sso_providers set allow_sign_up = false where provider_id = 'acme'");
    const newcomer = { ...ada, sub: "new-at-acme", email: "new@acme.example" };
    const refused = await signInThroughAcme(newcomer);
    expect(new URL(refused.location, "http://x").searchParams.get("error")).toBe(
      SSO_REFUSALS.notProvisioned,
    );
    const { rows } = await h.sql("select id from users where email = $1", [newcomer.email]);
    expect(rows).toEqual([]);
    expect((await signInThroughAcme(ada)).location).toBe("/account/security");

    await h.sql("update sso_providers set disabled = true where provider_id = 'acme'");
    const disabled = await signInThroughAcme(ada);
    expect(new URL(disabled.location, "http://x").searchParams.get("error")).toBe(
      SSO_REFUSALS.disabled,
    );
    await h.sql(
      "update sso_providers set disabled = false, allow_sign_up = true where provider_id = 'acme'",
    );
  });

  it("refuses every other way in at an enforced provider's domain, but not an admin's", async () => {
    const pat = "pat@acme.example";
    const operator = "it@acme.example";
    for (const email of [pat, operator]) {
      await h.auth.api.signUpEmail({ body: { email, password, name: "Someone" } });
      await h.sql("update users set email_verified = true where email = $1", [email]);
    }
    await h.sql("update users set role = 'admin' where email = $1", [operator]);
    expect((await passwordSignIn(pat)).status).toBe(200);

    await h.sql("update sso_providers set enforced = true where provider_id = 'acme'");
    const refused = await passwordSignIn(pat);
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: SSO_REQUIRED });
    expect((await passwordSignIn(operator)).status).toBe(200);
    expect((await passwordSignIn(personEmail)).status).toBe(200);
    expect((await signInThroughAcme(ada)).location).toBe("/account/security");
    await h.sql("update sso_providers set enforced = false where provider_id = 'acme'");
  });

  it("lets the provider own the second factor", async () => {
    await h.sql("update users set two_factor_required = true where email = $1", [ada.email]);
    const { browser } = await signInThroughAcme(ada);
    const session = await browser.request("GET", "/api/auth/get-session");
    expect(await session.json()).toMatchObject({ user: { email: ada.email } });
  });

  it("goes on with an app's sign-in after the company's", async () => {
    const cookie = [...admin.jar].map(([name, value]) => `${name}=${value}`).join("; ");
    const redirectUri = `${APP_ORIGIN}/oidc/callback`;
    const client = await h.auth.api.adminCreateOAuthClient({
      body: {
        client_name: "Example app",
        redirect_uris: [redirectUri],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code"],
        response_types: ["code"],
        require_pkce: true,
      },
      headers: new Headers({ cookie }),
    });
    const browser = h.browser(`198.51.100.${nextIp++}`);
    const verifier = randomBytes(32).toString("base64url");
    const query = new URLSearchParams({
      response_type: "code",
      client_id: client.client_id,
      redirect_uri: redirectUri,
      scope: "openid email",
      state: "app-state",
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
    });
    const authorize = await browser.request("GET", `/api/auth/oauth2/authorize?${query}`);
    const login = new URL(authorize.headers.get("location") ?? "", BASE_URL);
    expect(login.pathname).toBe("/login");

    const { rows } = await h.sql(
      "insert into organizations (name) values ('Acme Corp') returning id",
    );
    const organizationId = (rows[0] as { id: string }).id;
    await h.sql("update sso_providers set organization_id = $1 where provider_id = 'acme'", [
      organizationId,
    ]);

    const { location } = await signInThroughAcme(ada, browser, login.search.slice(1));
    const consentUrl = new URL(location, BASE_URL);
    expect(consentUrl.pathname).toBe("/consent");

    // The ID token says how they signed in, and through which organization.
    const consent = await browser.request("POST", "/api/auth/oauth2/consent", {
      json: { accept: true, oauth_query: consentUrl.search.slice(1) },
    });
    const code = new URL(String((await consent.json()).url)).searchParams.get("code") ?? "";
    const token = await browser.request("POST", "/api/auth/oauth2/token", {
      form: {
        grant_type: "authorization_code",
        client_id: client.client_id,
        code,
        redirect_uri: redirectUri,
        code_verifier: verifier,
      },
    });
    const claims = decodeJwt(String((await token.json()).id_token));
    expect(claims).toMatchObject({ auth_methods: ["fed"], sso_org: organizationId });
  });

  describe("an app that asks for a fresh sign-in", () => {
    const now = () => Math.floor(Date.now() / 1000);

    it("asks the company's provider again with prompt=login", async () => {
      const fresh = await stepUp({ prompt: "login" }, now());
      expect(fresh).toMatchObject({ asked: { prompt: "login", maxAge: null }, landed: "/consent" });

      const stale = await stepUp({ prompt: "login" }, now() - 3600);
      expect(stale.asked.prompt).toBe("login");
      expect(stale.error).toBe(SSO_REFUSALS.notFresh);
    });

    it("passes max_age on, and refuses a sign-in older than it", async () => {
      const recent = await stepUp({ max_age: "300" }, now() - 60);
      expect(recent).toMatchObject({ asked: { prompt: null, maxAge: "300" }, landed: "/consent" });

      const old = await stepUp({ max_age: "300" }, now() - 3600);
      expect(old.error).toBe(SSO_REFUSALS.notFresh);
    });

    it("asks again however the provider is named", async () => {
      const byDomain = await stepUp({ prompt: "login" }, now() - 3600, "domain");
      expect(byDomain.asked.prompt).toBe("login");
      expect(byDomain.error).toBe(SSO_REFUSALS.notFresh);
    });

    it("needs auth_time when the app gave max_age, but not for prompt=login alone", async () => {
      expect((await stepUp({ max_age: "300" }, undefined)).error).toBe(SSO_REFUSALS.notFresh);
      expect((await stepUp({ prompt: "login" }, undefined)).landed).toBe("/consent");
    });

    it("asks nothing more of the provider when the app doesn't", async () => {
      const plain = await stepUp({}, now() - 86_400);
      expect(plain).toMatchObject({ asked: { prompt: null, maxAge: null }, landed: "/consent" });
    });
  });

  it("tells apps when an admin ends the sessions a provider signed in", async () => {
    const cookie = [...admin.jar].map(([name, value]) => `${name}=${value}`).join("; ");
    const redirectUri = `${APP_ORIGIN}/zone/callback`;
    const client = await h.auth.api.adminCreateOAuthClient({
      body: {
        ...oidcClientDefaults([]),
        client_name: "Zone",
        redirect_uris: [redirectUri],
        token_endpoint_auth_method: "client_secret_basic",
        skip_consent: true,
        backchannel_logout_uri: LOGOUT_URI,
      },
      headers: new Headers({ cookie }),
    });
    const browser = h.browser(`198.51.100.${nextIp++}`);
    const verifier = randomBytes(32).toString("base64url");
    const query = new URLSearchParams({
      response_type: "code",
      client_id: client.client_id,
      redirect_uri: redirectUri,
      scope: "openid offline_access",
      state: "zone-state",
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
    });
    const authorize = await browser.request("GET", `/api/auth/oauth2/authorize?${query}`);
    const login = new URL(authorize.headers.get("location") ?? "", BASE_URL);
    const { location } = await signInThroughAcme(ada, browser, login.search.slice(1));
    const back = location.startsWith(redirectUri)
      ? location
      : ((await browser.request("GET", location)).headers.get("location") ?? "");
    const code = new URL(back).searchParams.get("code") ?? "";
    const token = await browser.request("POST", "/api/auth/oauth2/token", {
      form: {
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        code_verifier: verifier,
      },
      headers: {
        authorization: `Basic ${Buffer.from(`${client.client_id}:${client.client_secret}`).toString("base64")}`,
      },
    });
    expect((await token.json()).refresh_token).toEqual(expect.any(String));

    delivered = [];
    const { deliveries } = await h.webhookReceiver({ events: ["user.signed_out_everywhere"] });
    const ended = await admin.caller()({
      path: END_SSO_SESSIONS_PATH,
      body: { providerId: "acme" },
    });
    expect(ended.ok).toBe(true);
    await vi.waitFor(() => expect(delivered).toHaveLength(1));
    const { rows } = await h.sql("select id from users where email = $1", [ada.email]);
    // Every app lost Ada's tokens: services hear it as a sign-out everywhere, by policy.
    expect((await deliveries()).map((row) => row.payload)).toEqual([
      expect.objectContaining({
        user_id: (rows[0] as { id: string }).id,
        initiating_entity: "policy",
      }),
    ]);
    expect(decodeJwt(delivered[0] ?? "")).toMatchObject({
      aud: client.client_id,
      sub: (rows[0] as { id: string }).id,
    });
    const left = await h.sql(
      "select count(*)::int as n from sessions where sso_provider_id = 'acme'",
    );
    expect(left.rows[0]).toEqual({ n: 0 });
  });

  it("lets only an admin end a provider's sessions", async () => {
    const refused = await person.caller()({
      path: END_SSO_SESSIONS_PATH,
      body: { providerId: "acme" },
    });
    expect(refused.ok ? 200 : refused.error.status).toBe(403);
  });

  it("signs in only addresses at its verified domains, never an admin", async () => {
    const refusal = async (who: Person) =>
      new URL(
        (await signInThroughAcme(who, undefined, undefined, "provider")).location,
        "http://x",
      ).searchParams.get("error");

    expect(
      await refusal({
        sub: "outsider",
        email: "someone@elsewhere.example",
        email_verified: true,
        name: "Someone",
      }),
    ).toBe(SSO_REFUSALS.outsideDomain);
    expect(
      await refusal({
        sub: "two-ats",
        email: "ceo@elsewhere.example@acme.example",
        email_verified: true,
        name: "Two ats",
      }),
    ).toBe(SSO_REFUSALS.outsideDomain);
    const { rows } = await h.sql(
      "select count(*)::int as n from users where email like '%elsewhere.example%'",
    );
    expect(rows[0]).toEqual({ n: 0 });

    await h.auth.api.signUpEmail({
      body: { email: "boss@acme.example", password, name: "Boss" },
    });
    await h.sql(
      "update users set role = 'admin', email_verified = true where email = 'boss@acme.example'",
    );
    expect(
      await refusal({
        sub: "boss",
        email: "boss@acme.example",
        email_verified: true,
        name: "Boss",
      }),
    ).toBe(SSO_REFUSALS.adminAccount);
  });
});

describe("stepUpMet", () => {
  const asked = { askedAt: 1_000, login: true, providerId: "acme" };

  it("holds only through the provider the step-up was passed on to", () => {
    expect(stepUpMet(asked, "acme", 1_000, 1_010)).toBe(true);
    expect(stepUpMet(asked, "globex", 1_000, 1_010)).toBe(false);
    expect(stepUpMet({ askedAt: 1_000, login: true }, "acme", 1_000, 1_010)).toBe(false);
  });

  it("needs auth_time after the request, or within max_age", () => {
    expect(stepUpMet(asked, "acme", 900, 1_010)).toBe(false);
    expect(stepUpMet(asked, "acme", undefined, 1_010)).toBe(true);
    const recent = { askedAt: 1_000, login: false, maxAge: 300, providerId: "acme" };
    expect(stepUpMet(recent, "acme", 800, 1_010)).toBe(true);
    expect(stepUpMet(recent, "acme", 600, 1_010)).toBe(false);
    expect(stepUpMet(recent, "acme", undefined, 1_010)).toBe(false);
  });
});
