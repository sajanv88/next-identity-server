// Signing in with a passkey through the login page's server functions, against the real
// configuration (PGlite), with a software authenticator for the browser and the device.
import { createHash, randomBytes } from "node:crypto";
import * as v from "valibot";
import { beforeAll, describe, expect, it } from "vitest";
import { AUTH_PAGES } from "@/shared/auth/auth-pages";
import { createAuthenticator } from "@/shared/auth/test-authenticator";
import { APP_ORIGIN, BASE_URL, createHarness, linkIn } from "@/shared/auth/test-harness";
import { PasskeyAssertionSchema } from "./schemas/passkey-sign-in";
import { passkeySignIn, passkeySignInOptions } from "./server/passkey-sign-in";

type Harness = Awaited<ReturnType<typeof createHarness>>;
type Browser = ReturnType<Harness["browser"]>;
type Authenticator = ReturnType<typeof createAuthenticator>;

const password = "correct horse battery staple";
const RP_ID = "auth.localtest.me";
const redirectUri = `${APP_ORIGIN}/oidc/callback`;
const ORGANIZATION = "6e1d8b63-69b6-4d9f-8b46-3a7a1a8c2d01";

describe("signing in with a passkey", () => {
  let h: Harness;
  let clientId = "";
  let nextIp = 1;

  const fresh = () => h.browser(`198.51.100.${nextIp++}`);

  async function confirmed(email: string): Promise<Browser> {
    const browser = fresh();
    await browser.request("POST", "/api/auth/sign-up/email", {
      json: { email, password, name: "Person" },
    });
    await browser.request("GET", linkIn(h.emails.at(-1)));
    return browser;
  }

  async function passwordSession(email: string): Promise<Browser> {
    const browser = fresh();
    const response = await browser.request("POST", "/api/auth/sign-in/email", {
      json: { email, password },
    });
    expect(response.status).toBe(200);
    return browser;
  }

  async function personWithPasskey(email: string): Promise<Authenticator> {
    await confirmed(email);
    const browser = await passwordSession(email);
    const session = (await (await browser.request("GET", "/api/auth/get-session")).json()) as {
      session: { id: string };
      user: { id: string };
    };
    await h.auth.api.allowPasskeyEnrollment({
      body: { sessionId: session.session.id, userId: session.user.id },
    });
    const device = createAuthenticator({ origin: BASE_URL, rpId: RP_ID });
    const options = await browser.request("GET", "/api/auth/passkey/generate-register-options");
    const added = await browser.request("POST", "/api/auth/passkey/verify-registration", {
      json: { response: device.create(await options.json()), name: "Laptop" },
    });
    expect(added.status).toBe(200);
    return device;
  }

  /** What the button does: options, the device's answer, then the action's server call. */
  async function signInWith(device: Authenticator, oauthQuery = "", browser = fresh()) {
    const options = await passkeySignInOptions(browser.caller());
    if (!options) throw new Error("no options");
    const response = v.parse(PasskeyAssertionSchema, device.get(options));
    return { browser, outcome: await passkeySignIn(browser.caller(), response, oauthQuery) };
  }

  async function signedQuery(browser: Browser): Promise<string> {
    const query = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: "openid",
      state: "st",
      code_challenge: createHash("sha256").update(randomBytes(16)).digest("base64url"),
      code_challenge_method: "S256",
    });
    const authorize = await browser.request("GET", `/api/auth/oauth2/authorize?${query}`);
    return new URL(authorize.headers.get("location") ?? "", BASE_URL).search.slice(1);
  }

  async function sessionUser(browser: Browser) {
    const response = await browser.request("GET", "/api/auth/get-session");
    return ((await response.json()) as { user?: { email: string } } | null)?.user?.email;
  }

  beforeAll(async () => {
    h = await createHarness({ passkeys: { rpId: RP_ID } });
    await confirmed("admin@localtest.me");
    await h.sql("update users set role = 'admin' where email = $1", ["admin@localtest.me"]);
    const admin = await passwordSession("admin@localtest.me");
    const client = await h.auth.api.adminCreateOAuthClient({
      body: { client_name: "Example app", redirect_uris: [redirectUri] },
      headers: new Headers({
        cookie: [...admin.jar].map(([name, value]) => `${name}=${value}`).join("; "),
      }),
    });
    clientId = client.client_id;
  });

  it("signs in outside an app, recorded as a key and two factors", async () => {
    const device = await personWithPasskey("ada@localtest.me");
    const { browser, outcome } = await signInWith(device);
    expect(outcome).toEqual({ kind: "signed-in" });
    expect(await sessionUser(browser)).toBe("ada@localtest.me");
    const { rows } = await h.sql(
      "select s.auth_methods from sessions s join users u on u.id = s.user_id where u.email = $1 order by s.created_at desc limit 1",
      ["ada@localtest.me"],
    );
    expect(rows).toEqual([{ auth_methods: "pop mfa" }]);
  });

  it("continues an app's sign-in to consent", async () => {
    const device = await personWithPasskey("grace@localtest.me");
    const browser = fresh();
    const { outcome } = await signInWith(device, await signedQuery(browser), browser);
    if (outcome.kind !== "continue") throw new Error(`expected continue, got ${outcome.kind}`);
    expect(new URL(outcome.url, BASE_URL).pathname).toBe(AUTH_PAGES.consent);
  });

  it("asks for no code when two-factor is on", async () => {
    const device = await personWithPasskey("totp@localtest.me");
    await h.sql("update users set two_factor_enabled = true where email = $1", [
      "totp@localtest.me",
    ]);
    const { browser, outcome } = await signInWith(device);
    expect(outcome).toEqual({ kind: "signed-in" });
    expect([...browser.jar.keys()]).not.toContain("nvx-auth.two_factor");
  });

  it("meets required two-factor, which still holds a password session", async () => {
    const device = await personWithPasskey("required@localtest.me");
    await h.sql("update users set two_factor_required = true where email = $1", [
      "required@localtest.me",
    ]);
    expect(await sessionUser(await passwordSession("required@localtest.me"))).toBeUndefined();
    const { browser } = await signInWith(device);
    expect(await sessionUser(browser)).toBe("required@localtest.me");
  });

  it("keeps a passkey session when an organization starts requiring two-factor", async () => {
    const device = await personWithPasskey("pat@initech.example");
    const { browser: withPasskey } = await signInWith(device);
    await passwordSession("pat@initech.example");
    await h.sql(
      "insert into organizations (id, name, require_two_factor) values ($1, 'Initech', true)",
      [ORGANIZATION],
    );
    await h.sql(
      "insert into organization_domains (organization_id, domain, verified_at) values ($1, 'initech.example', now())",
      [ORGANIZATION],
    );
    await h.endPolicySessions(ORGANIZATION);
    expect(await sessionUser(withPasskey)).toBe("pat@initech.example");
    const { rows } = await h.sql(
      "select count(*)::int as n from sessions s join users u on u.id = s.user_id where u.email = $1 and s.auth_methods = 'pwd'",
      ["pat@initech.example"],
    );
    expect(rows).toEqual([{ n: 0 }]);
  });

  it("is refused where the company requires single sign-on", async () => {
    const device = await personWithPasskey("wile@acme.example");
    await h.sql(
      `insert into sso_providers (provider_id, issuer, domain, domain_verified, enforced, name, oidc_config)
       values ('acme', 'https://idp.acme.example', 'acme.example', true, true, 'Acme', '{}')`,
    );
    const { outcome } = await signInWith(device);
    expect(outcome).toEqual({
      kind: "problem",
      problem: { kind: "message", message: "ssoRequired" },
    });
  });

  it("says a removed passkey isn't registered, and a disabled account is disabled", async () => {
    const removed = await personWithPasskey("removed@localtest.me");
    await h.sql("delete from passkeys where user_id = (select id from users where email = $1)", [
      "removed@localtest.me",
    ]);
    expect((await signInWith(removed)).outcome).toEqual({
      kind: "problem",
      problem: { kind: "message", message: "passkeyUnknown" },
    });

    const disabled = await personWithPasskey("disabled@localtest.me");
    await h.sql("update users set banned = true where email = $1", ["disabled@localtest.me"]);
    expect((await signInWith(disabled)).outcome).toEqual({
      kind: "problem",
      problem: { kind: "message", message: "accountDisabled" },
    });
  });

  it("takes only an answer shaped like the browser's", async () => {
    const device = await personWithPasskey("shape@localtest.me");
    const options = await passkeySignInOptions(fresh().caller());
    if (!options) throw new Error("no options");
    const answer = device.get(options);
    expect(v.safeParse(PasskeyAssertionSchema, answer).success).toBe(true);
    expect(v.safeParse(PasskeyAssertionSchema, { ...answer, type: "password" }).success).toBe(
      false,
    );
    expect(
      v.safeParse(PasskeyAssertionSchema, {
        ...answer,
        response: { ...answer.response, signature: "a".repeat(2000) },
      }).success,
    ).toBe(false);
    expect(
      v.safeParse(PasskeyAssertionSchema, {
        ...answer,
        clientExtensionResults: { x: "a".repeat(2000) },
      }).success,
    ).toBe(false);
  });
});
