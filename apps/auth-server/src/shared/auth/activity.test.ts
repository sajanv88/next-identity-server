// The activity log through the real createAuth() configuration: what a sign-in, consent, the
// token endpoint and a sign-out record, and that nothing typed or secret is kept.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { encodeBasicCredentials } from "@better-auth/core/oauth2";
import type { GenericEndpointContext } from "better-auth";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { parseProvisionFile, provision } from "../../../scripts/provision-core";
import { requestedClientId } from "./activity";
import { APP_ORIGIN, BASE_URL, createHarness, linkIn, testOAuth } from "./test-harness";

type Harness = Awaited<ReturnType<typeof createHarness>>;
type Browser = ReturnType<Harness["browser"]>;
type Credentials = { clientId: string; secret: string };
type Event = {
  type: string;
  user_id: string | null;
  client_id: string | null;
  resources: string[];
  scopes: string[];
  outcome: string;
  detail: string | null;
  ip: string | null;
};

const mcp = "https://mcp.localtest.me/mcp";
const api = "https://api.localtest.me";
const oauth = testOAuth({ resources: [mcp, api], mcpResources: [mcp], apiScopes: ["tools"] });
const adminEmail = "ops@localtest.me";
const email = "person@localtest.me";
const password = "correct horse battery staple";
const redirectUri = `${APP_ORIGIN}/agent/callback`;
const personIp = "203.0.113.40";

const basic = ({ clientId, secret }: Credentials) =>
  `Basic ${Buffer.from(`${clientId}:${secret}`).toString("base64")}`;

describe("activity log", () => {
  let h: Harness;
  let person: Browser;
  let personId: string;
  const credentials = new Map<string, Credentials>();

  function as(name: string): Credentials {
    const found = credentials.get(name);
    if (!found) throw new Error(`no client ${name}`);
    return found;
  }

  async function events(): Promise<Event[]> {
    await h.settled();
    const { rows } = await h.sql(
      "select type, user_id, client_id, resources, scopes, outcome, detail, ip from activity_events order by at, id",
    );
    return rows as Event[];
  }

  async function signIn(browser: Browser) {
    const response = await browser.request("POST", "/api/auth/sign-in/email", {
      json: { email, password },
    });
    expect(response.status).toBe(200);
  }

  /** The person signs in to the agent, consenting, and the agent gets tokens. */
  async function tokensFor(form: Record<string, string>, scope: string) {
    const verifier = randomBytes(32).toString("base64url");
    const authorize = await person.request(
      "GET",
      `/api/auth/oauth2/authorize?${new URLSearchParams({
        response_type: "code",
        client_id: as("Agent").clientId,
        redirect_uri: redirectUri,
        scope,
        state: "s",
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
        code_challenge_method: "S256",
        ...form,
      })}`,
    );
    let location = new URL(authorize.headers.get("location") ?? "", BASE_URL);
    if (location.pathname === "/consent") {
      const consent = await person.request("POST", "/api/auth/oauth2/consent", {
        json: { accept: true, oauth_query: location.search.slice(1) },
      });
      location = new URL(String(((await consent.json()) as { url?: string }).url));
    }
    const token = await person.request("POST", "/api/auth/oauth2/token", {
      form: {
        grant_type: "authorization_code",
        code: location.searchParams.get("code") ?? "",
        redirect_uri: redirectUri,
        code_verifier: verifier,
        ...form,
      },
      headers: { authorization: basic(as("Agent")) },
    });
    expect(token.status).toBe(200);
    return (await token.json()) as { access_token: string; refresh_token?: string };
  }

  beforeAll(async () => {
    h = await createHarness({ oauth });
    await h.auth.api.signUpEmail({
      body: { email: adminEmail, password: "ops admin passphrase", name: "Ops" },
    });
    await h.sql("update users set role = 'admin', email_verified = true where email = $1", [
      adminEmail,
    ]);
    const results = await provision(h.auth, h.database, {
      adminEmail,
      file: parseProvisionFile({
        clients: [
          {
            type: "web",
            name: "Agent",
            redirectUris: [redirectUri],
            scopes: ["tools"],
            resources: [mcp],
          },
          { type: "machine", name: "Service", scopes: ["tools"], resources: [api] },
        ],
      }),
      oauth,
    });
    for (const result of results) {
      credentials.set(result.name, {
        clientId: result.clientId,
        secret: result.clientSecret ?? "",
      });
    }
    person = h.browser(personIp);
    await person.request("POST", "/api/auth/sign-up/email", {
      json: { email, password, name: "Person" },
    });
    await person.request("GET", linkIn(h.emails.at(-1)));
    const { rows } = await h.sql("select id from users where email = $1", [email]);
    personId = String((rows[0] as { id: string }).id);
  });

  beforeEach(async () => {
    await h.settled();
    await h.sql("delete from activity_events");
  });

  it("records a sign-in with how it signed in and from where, and a sign-out", async () => {
    const browser = h.browser("198.51.100.7");
    await signIn(browser);
    await browser.request("POST", "/api/auth/sign-out", { json: {} });
    expect(await events()).toEqual([
      expect.objectContaining({
        type: "sign_in",
        user_id: personId,
        outcome: "ok",
        detail: "pwd",
        // The client, not the ingress in front of it.
        ip: "198.51.100.7",
      }),
      expect.objectContaining({ type: "sign_out", user_id: personId, detail: "self" }),
    ]);
  });

  it("records failed sign-ins by their code, with the account but never the address typed", async () => {
    const browser = h.browser("198.51.100.8");
    await browser.request("POST", "/api/auth/sign-in/email", {
      json: { email, password: "wrong password entirely" },
    });
    await browser.request("POST", "/api/auth/sign-in/email", {
      json: { email: "nobody@localtest.me", password: "wrong password entirely" },
    });
    expect(await events()).toEqual([
      expect.objectContaining({
        type: "sign_in_failed",
        user_id: personId,
        outcome: "INVALID_EMAIL_OR_PASSWORD",
        detail: "sign-in.email",
      }),
      expect.objectContaining({ type: "sign_in_failed", user_id: null }),
    ]);
    const { rows } = await h.sql("select * from activity_events");
    expect(JSON.stringify(rows)).not.toMatch(/@|wrong password/);
  });

  it("records consent and a token for an API, with the person, the app, the API and the scopes", async () => {
    await signIn(person);
    const tokens = await tokensFor({ resource: mcp }, "openid tools");
    const recorded = await events();
    const agent = as("Agent").clientId;
    expect(recorded).toEqual([
      expect.objectContaining({ type: "sign_in", user_id: personId }),
      expect.objectContaining({
        type: "consent_granted",
        user_id: personId,
        client_id: agent,
        resources: [mcp],
        scopes: ["openid", "tools"],
      }),
      expect.objectContaining({
        type: "token_issued",
        user_id: personId,
        client_id: agent,
        // The API, without the userinfo endpoint that openid adds to the audience.
        resources: [mcp],
        scopes: ["openid", "tools"],
        outcome: "ok",
        detail: "authorization_code",
        ip: personIp,
      }),
    ]);
    const { rows } = await h.sql("select * from activity_events");
    expect(JSON.stringify(rows)).not.toContain(tokens.access_token);
  });

  it("records an opaque token by its stored row, then the refresh and the revocation", async () => {
    await signIn(person);
    const tokens = await tokensFor({}, "openid offline_access");
    const refresh = await person.request("POST", "/api/auth/oauth2/token", {
      form: { grant_type: "refresh_token", refresh_token: tokens.refresh_token ?? "" },
      headers: { authorization: basic(as("Agent")) },
    });
    const refreshed = (await refresh.json()) as { refresh_token: string };
    await person.request("POST", "/api/auth/oauth2/revoke", {
      form: { token: refreshed.refresh_token, token_type_hint: "refresh_token" },
      headers: { authorization: basic(as("Agent")) },
    });
    const agent = as("Agent").clientId;
    const tokenEvents = (await events()).filter((event) => event.type.startsWith("token_"));
    expect(tokenEvents).toEqual([
      expect.objectContaining({
        type: "token_issued",
        user_id: personId,
        client_id: agent,
        detail: "authorization_code",
        resources: [],
      }),
      expect.objectContaining({
        type: "token_issued",
        user_id: personId,
        client_id: agent,
        detail: "refresh_token",
      }),
      expect.objectContaining({
        type: "token_revoked",
        user_id: personId,
        client_id: agent,
        outcome: "ok",
      }),
    ]);
  });

  it("records a refused refresh with the person it was for", async () => {
    await signIn(person);
    const tokens = await tokensFor({}, "openid offline_access");
    const refresh = () =>
      person.request("POST", "/api/auth/oauth2/token", {
        form: { grant_type: "refresh_token", refresh_token: tokens.refresh_token ?? "" },
        headers: { authorization: basic(as("Agent")) },
      });
    await refresh();
    await h.sql("update oauth_refresh_tokens set revoked = now()");
    expect((await refresh()).status).toBe(400);
    expect((await events()).at(-1)).toMatchObject({
      type: "token_refused",
      user_id: personId,
      client_id: as("Agent").clientId,
      outcome: "invalid_grant",
      detail: "refresh_token",
    });
  });

  it("records a service's own token without a person, and an API it isn't linked to", async () => {
    const service = h.browser("192.0.2.9");
    const ask = (resource: string) =>
      service.request("POST", "/api/auth/oauth2/token", {
        form: { grant_type: "client_credentials", scope: "tools", resource },
        headers: { authorization: basic(as("Service")) },
      });
    expect((await ask(api)).status).toBe(200);
    expect((await ask(mcp)).status).toBe(400);
    const serviceId = as("Service").clientId;
    expect(await events()).toEqual([
      expect.objectContaining({
        type: "token_issued",
        user_id: null,
        client_id: serviceId,
        resources: [api],
        scopes: ["tools"],
        detail: "client_credentials",
        ip: "192.0.2.9",
      }),
      expect.objectContaining({
        type: "token_refused",
        user_id: null,
        client_id: serviceId,
        resources: [mcp],
        outcome: "invalid_target",
      }),
    ]);
  });

  it("records no revocation it can't vouch for, and no consent the server refused", async () => {
    await signIn(person);
    const tokens = await tokensFor({}, "openid offline_access");
    await h.sql("delete from activity_events");
    const forged = `e30.${Buffer.from(JSON.stringify({ sub: personId, client_id: "x" })).toString("base64url")}.sig`;
    const revoke = (token: string, client: Credentials) =>
      person.request("POST", "/api/auth/oauth2/revoke", {
        form: { token },
        headers: { authorization: basic(client) },
      });
    // A made-up JWT, someone else's token, and a client that can't authenticate.
    await revoke(forged, as("Agent"));
    await revoke(tokens.refresh_token ?? "", as("Service"));
    await revoke(tokens.refresh_token ?? "", { clientId: as("Agent").clientId, secret: "wrong" });
    // A consent answer with a query whose signature doesn't hold.
    await person.request("POST", "/api/auth/oauth2/consent", {
      json: { accept: false, oauth_query: `client_id=${as("Service").clientId}&scope=tools&sig=x` },
    });
    expect(
      (await events()).filter((event) => event.type !== "sign_in" && event.type !== "sign_out"),
    ).toEqual([]);
  });

  it("records revoking an opaque access token, sent with or without a scheme", async () => {
    await signIn(person);
    const first = await tokensFor({}, "openid");
    const second = await tokensFor({}, "openid");
    await h.sql("delete from activity_events");
    const revoke = (token: string) =>
      person.request("POST", "/api/auth/oauth2/revoke", {
        form: { token, token_type_hint: "access_token" },
        headers: { authorization: basic(as("Agent")) },
      });
    await revoke(first.access_token);
    await revoke(`Bearer ${second.access_token}`);
    // Again: nothing left to revoke.
    await revoke(first.access_token);
    const revoked = (await events()).filter((event) => event.type === "token_revoked");
    expect(revoked).toEqual([
      expect.objectContaining({
        user_id: personId,
        client_id: as("Agent").clientId,
        detail: "access",
      }),
      expect.objectContaining({ user_id: personId, detail: "access" }),
    ]);
  });

  it("records a revocation once, from the request that made it, when two race", async () => {
    // A browser of its own: the earlier tests used up this address's sign-ins.
    person = h.browser("198.51.100.90");
    await signIn(person);
    const tokens = await tokensFor({}, "openid offline_access");
    await h.sql("delete from activity_events");
    const revoke = (ip: string, client: Credentials) =>
      h.browser(ip).request("POST", "/api/auth/oauth2/revoke", {
        form: { token: tokens.refresh_token ?? "", token_type_hint: "refresh_token" },
        headers: { authorization: basic(client) },
      });
    await Promise.all([revoke("192.0.2.66", as("Service")), revoke("192.0.2.77", as("Agent"))]);
    expect((await events()).filter((event) => event.type === "token_revoked")).toEqual([
      expect.objectContaining({
        user_id: personId,
        client_id: as("Agent").clientId,
        detail: "refresh",
        ip: "192.0.2.77",
      }),
    ]);
  });

  it("records a revocation by a client that authenticates with a signed assertion", async () => {
    person = h.browser("198.51.100.91");
    await signIn(person);
    const tokens = await tokensFor({}, "openid offline_access");
    await h.sql("delete from activity_events");
    const agent = as("Agent").clientId;
    const { rows } = await h.sql(
      "select token_endpoint_auth_method from oauth_clients where client_id = $1",
      [agent],
    );
    const method = (rows[0] as { token_endpoint_auth_method: string | null })
      .token_endpoint_auth_method;
    const { publicKey, privateKey } = await generateKeyPair("RS256");
    const jwk = { ...(await exportJWK(publicKey)), alg: "RS256", use: "sig", kid: "k1" };
    await h.sql(
      "update oauth_clients set token_endpoint_auth_method = 'private_key_jwt', jwks = $1 where client_id = $2",
      [JSON.stringify({ keys: [jwk] }), agent],
    );
    try {
      const assertion = await new SignJWT({})
        .setProtectedHeader({ alg: "RS256", kid: "k1" })
        .setIssuer(agent)
        .setSubject(agent)
        .setAudience(BASE_URL)
        .setJti(randomUUID())
        .setIssuedAt()
        .setExpirationTime("1m")
        .sign(privateKey);
      const response = await person.request("POST", "/api/auth/oauth2/revoke", {
        form: {
          token: tokens.refresh_token ?? "",
          token_type_hint: "refresh_token",
          client_assertion_type: "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
          client_assertion: assertion,
        },
      });
      expect(response.status).toBe(200);
      expect((await events()).filter((event) => event.type === "token_revoked")).toEqual([
        expect.objectContaining({ user_id: personId, client_id: agent, detail: "refresh" }),
      ]);
    } finally {
      await h.sql(
        "update oauth_clients set token_endpoint_auth_method = $1, jwks = null where client_id = $2",
        [method, agent],
      );
    }
  });

  it("names the client that authenticated, not one an empty or extra parameter names", async () => {
    person = h.browser("198.51.100.92");
    await signIn(person);
    const tokens = await tokensFor({}, "openid offline_access");
    await h.sql("delete from activity_events");
    const agent = as("Agent").clientId;
    const service = as("Service").clientId;
    // Basic authenticates the agent; the empty assertion and the service's id don't count.
    await person.request("POST", "/api/auth/oauth2/revoke", {
      form: {
        token: tokens.refresh_token ?? "",
        token_type_hint: "refresh_token",
        client_assertion: "",
        client_id: "",
      },
      headers: { authorization: basic(as("Agent")) },
    });
    await h.browser("192.0.2.30").request("POST", "/api/auth/oauth2/token", {
      form: {
        grant_type: "client_credentials",
        scope: "tools",
        resource: mcp,
        client_assertion: "",
      },
      headers: { authorization: basic(as("Service")) },
    });
    const recorded = (await events()).filter((event) => event.type.startsWith("token_"));
    expect(recorded).toEqual([
      expect.objectContaining({ type: "token_revoked", client_id: agent }),
      expect.objectContaining({
        type: "token_refused",
        client_id: service,
        outcome: "invalid_target",
      }),
    ]);
    expect(recorded.map((event) => event.client_id)).not.toContain("");
  });

  it("doesn't record a refusal that says nothing about access", async () => {
    await h.browser("192.0.2.10").request("POST", "/api/auth/oauth2/token", {
      form: { grant_type: "client_credentials", scope: "tools" },
      headers: { authorization: basic({ clientId: as("Service").clientId, secret: "wrong" }) },
    });
    expect(await events()).toEqual([]);
  });
});

describe("the client a request authenticated as", () => {
  const ctx = (headers: Record<string, string>, form: Record<string, string>) =>
    ({
      request: new Request(`${BASE_URL}/api/auth/oauth2/revoke`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
        body: new URLSearchParams(form).toString(),
      }),
      body: form,
    }) as unknown as GenericEndpointContext;

  it("decodes Basic as the plugin does, and then ignores the body", async () => {
    const authorization = encodeBasicCredentials("app one&two", "secret");
    expect(await requestedClientId(ctx({ authorization }, { client_id: "someone-else" }))).toBe(
      "app one&two",
    );
  });

  it("names nobody for a header the plugin would refuse", async () => {
    expect(
      await requestedClientId(ctx({ authorization: "Bearer abc" }, { client_id: "someone-else" })),
    ).toBeUndefined();
    const noSecret = `Basic ${Buffer.from("app:").toString("base64")}`;
    expect(
      await requestedClientId(ctx({ authorization: noSecret }, { client_id: "someone-else" })),
    ).toBeUndefined();
  });

  it("takes a form's first non-empty client_id without a header", async () => {
    expect(await requestedClientId(ctx({}, { client_id: "public-app" }))).toBe("public-app");
  });
});
