// Dynamic Client Registration (RFC 7591) through the real createAuth() configuration: what
// Cursor and other MCP clients send, in each CLIENT_REGISTRATION mode.
import { createHash, randomBytes } from "node:crypto";
import { createClientRegistrationToken } from "@repo/db";
import { beforeAll, describe, expect, it } from "vitest";
import type { ServerEnv } from "@/shared/config/env";
import {
  deleteUnusedRegistrations,
  newRegistrationToken,
  REGISTRATION_TOKEN_PREFIX,
  registrationTokenHash,
} from "./client-registration";
import { authorizationServerMetadataResponse } from "./discovery";
import { BASE_URL, createHarness, linkIn, testOAuth } from "./test-harness";

type Harness = Awaited<ReturnType<typeof createHarness>>;
type Browser = ReturnType<Harness["browser"]>;

const password = "correct horse battery staple";
const mcp = "https://mcp.example.com/mcp";
const crm = "https://crm.example.com";
const cursorRedirect = "cursor://anysphere.cursor-mcp/oauth/callback";

/** What Cursor registers: no application_type, a private-use redirect URI, no secret. */
function cursorRegistration(overrides: Record<string, unknown> = {}) {
  return {
    client_name: "Cursor",
    redirect_uris: [cursorRedirect],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
    ...overrides,
  };
}

function oauth(clientRegistration: ServerEnv["oauth"]["clientRegistration"]) {
  return testOAuth({
    resources: [mcp, crm],
    mcpResources: [mcp],
    apiScopes: ["tools"],
    clientRegistration,
  });
}

/** Each registration from its own address: the plugin allows 5 a minute per IP. */
let nextIp = 1;
async function register(
  h: Harness,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
) {
  const response = await h
    .browser(`198.51.100.${nextIp++}`)
    .request("POST", "/api/auth/oauth2/register", { json: body, headers });
  return {
    status: response.status,
    body: (await response.json()) as Record<string, unknown> & {
      client_id?: string;
      error?: string;
    },
  };
}

async function clientRow(h: Harness, clientId: string) {
  const { rows } = await h.sql(
    "select user_id, reference_id, client_discovery_id, application_type, skip_consent from oauth_clients where client_id = $1",
    [clientId],
  );
  return rows[0] as Record<string, unknown> | undefined;
}

async function linksOf(h: Harness, clientId: string) {
  const { rows } = await h.sql(
    "select resource_id from oauth_client_resources where client_id = $1 order by resource_id",
    [clientId],
  );
  return rows.map((row) => (row as { resource_id: string }).resource_id);
}

async function registrationEndpoint(h: Harness) {
  const response = await authorizationServerMetadataResponse(
    h.auth,
    new Request(`${BASE_URL}/.well-known/oauth-authorization-server`),
  );
  return ((await response.json()) as { registration_endpoint?: string }).registration_endpoint;
}

async function signedIn(h: Harness, email: string, ip: string): Promise<Browser> {
  const browser = h.browser(ip);
  await browser.request("POST", "/api/auth/sign-up/email", {
    json: { email, password, name: "Person" },
  });
  await browser.request("GET", linkIn(h.emails.at(-1)));
  return browser;
}

describe("client registration off (the default)", () => {
  it("refuses every registration and advertises no endpoint", async () => {
    const h = await createHarness({ oauth: { ...oauth("off"), mcpResources: [] } });
    expect(await register(h, cursorRegistration())).toMatchObject({
      status: 403,
      body: { error: "access_denied" },
    });
    expect(await registrationEndpoint(h)).toBeUndefined();
  });
});

describe("open client registration", () => {
  let h: Harness;
  let person: Browser;

  beforeAll(async () => {
    h = await createHarness({ oauth: oauth("open") });
    person = await signedIn(h, "person@example.com", "203.0.113.130");
  });

  it("advertises the endpoint", async () => {
    expect(await registrationEndpoint(h)).toBe(`${BASE_URL}/api/auth/oauth2/register`);
  });

  it("registers Cursor as a native public client with no owner, linked to the MCP servers", async () => {
    const { status, body } = await register(h, cursorRegistration());
    expect(status).toBe(201);
    expect(body).not.toHaveProperty("client_secret");
    const clientId = String(body.client_id);
    expect(await clientRow(h, clientId)).toMatchObject({
      user_id: null,
      reference_id: null,
      client_discovery_id: null,
      application_type: "native",
    });
    expect((await clientRow(h, clientId))?.skip_consent).not.toBe(true);
    expect(await linksOf(h, clientId)).toEqual([mcp]);
  });

  it("signs Cursor in through consent, with a token for the MCP server and none for another API", async () => {
    const { body } = await register(h, cursorRegistration());
    const clientId = String(body.client_id);

    const authorize = async (resource: string) => {
      const verifier = randomBytes(32).toString("base64url");
      const query = new URLSearchParams({
        response_type: "code",
        client_id: clientId,
        redirect_uri: cursorRedirect,
        scope: "openid tools",
        state: "cursor-state",
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
        code_challenge_method: "S256",
        resource,
      });
      const response = await person.request("GET", `/api/auth/oauth2/authorize?${query}`);
      return { verifier, location: response.headers.get("location") ?? "" };
    };

    const { verifier, location } = await authorize(mcp);
    const consent = new URL(location, BASE_URL);
    expect(consent.pathname).toBe("/consent");
    const answer = await person.request("POST", "/api/auth/oauth2/consent", {
      json: { accept: true, oauth_query: consent.search.slice(1) },
    });
    const callback = new URL(String(((await answer.json()) as { url?: string }).url));
    expect(callback.protocol).toBe("cursor:");
    const token = await person.request("POST", "/api/auth/oauth2/token", {
      form: {
        grant_type: "authorization_code",
        code: callback.searchParams.get("code") ?? "",
        redirect_uri: cursorRedirect,
        client_id: clientId,
        code_verifier: verifier,
        resource: mcp,
      },
    });
    const tokens = (await token.json()) as { access_token?: string };
    expect(token.status).toBe(200);
    const [, payload = ""] = String(tokens.access_token).split(".");
    const { aud } = JSON.parse(Buffer.from(payload, "base64url").toString()) as { aud: unknown };
    expect([aud].flat()).toContain(mcp);

    const other = new URL((await authorize(crm)).location);
    expect(`${other.protocol}//${other.host}${other.pathname}`).toBe(cursorRedirect);
    expect(other.searchParams.get("error")).toBe("invalid_target");
  });

  it("takes a loopback redirect without application_type as a native client's", async () => {
    const { status, body } = await register(
      h,
      cursorRegistration({
        client_name: "Claude Code",
        redirect_uris: ["http://127.0.0.1/callback"],
      }),
    );
    expect(status).toBe(201);
    expect((await clientRow(h, String(body.client_id)))?.application_type).toBe("native");
  });

  it("refuses a registration that names an API other than the MCP servers", async () => {
    expect(await register(h, cursorRegistration({ resources: [crm] }))).toMatchObject({
      status: 400,
      body: { error: "invalid_target" },
    });
  });

  it("refuses skip_consent, client credentials, and a web client's http redirect", async () => {
    expect((await register(h, cursorRegistration({ skip_consent: true }))).status).toBe(400);
    expect(
      await register(h, cursorRegistration({ grant_types: ["client_credentials"] })),
    ).toMatchObject({ status: 400, body: { error: "invalid_client_metadata" } });
    expect(
      await register(
        h,
        cursorRegistration({
          application_type: "web",
          redirect_uris: ["http://evil.example.com/callback"],
        }),
      ),
    ).toMatchObject({ status: 400, body: { error: "invalid_redirect_uri" } });
  });

  it("deletes registrations nobody used after a week, and keeps the ones signed in with", async () => {
    const unused = String((await register(h, cursorRegistration())).body.client_id);
    const used = String((await register(h, cursorRegistration())).body.client_id);
    const { rows } = await h.sql("select id from users limit 1");
    await h.sql(
      "insert into oauth_consents (client_id, user_id, scopes) values ($1, $2, '{openid}')",
      [used, (rows[0] as { id: string }).id],
    );
    // Not old enough yet.
    expect(await deleteUnusedRegistrations(h.database)).toBe(0);

    const { deliveries } = await h.webhookReceiver({ events: ["client.deleted"] });
    const inEightDays = new Date(Date.now() + 8 * 24 * 60 * 60 * 1000);
    const deleted = await deleteUnusedRegistrations(h.database, inEightDays, h.webhooks);
    expect(deleted).toBeGreaterThanOrEqual(1);
    expect(await clientRow(h, unused)).toBeUndefined();
    expect(await clientRow(h, used)).toBeDefined();
    // client.created was sent when it registered; its deletion is told too.
    expect((await deliveries()).map((row) => row.payload.client_id)).toContain(unused);
  });
});

describe("client registration with an initial access token", () => {
  let h: Harness;

  beforeAll(async () => {
    h = await createHarness({ oauth: oauth("token") });
  });

  async function token(maxRegistrations: number, expiresAt = new Date(Date.now() + 60_000)) {
    const { token: value, tokenHash } = newRegistrationToken();
    await createClientRegistrationToken(h.database, {
      name: "Agents",
      tokenHash,
      maxRegistrations,
      expiresAt,
    });
    return value;
  }

  it("makes tokens that are only stored hashed", () => {
    const { token: value, tokenHash } = newRegistrationToken();
    expect(value.startsWith(REGISTRATION_TOKEN_PREFIX)).toBe(true);
    expect(tokenHash).toBe(registrationTokenHash(value));
    expect(tokenHash).not.toContain(value);
  });

  it("refuses a registration without a token, or with one it doesn't know", async () => {
    expect((await register(h, cursorRegistration())).status).toBe(401);
    expect(
      await register(h, cursorRegistration(), { authorization: "Bearer nrt_not-a-real-token" }),
    ).toMatchObject({ status: 401, body: { error: "invalid_token" } });
  });

  it("registers with a token up to its limit, the clients unowned and linked to the MCP servers", async () => {
    const value = await token(2);
    const headers = { authorization: `Bearer ${value}` };
    const first = await register(h, cursorRegistration(), headers);
    expect(first.status).toBe(201);
    expect(await clientRow(h, String(first.body.client_id))).toMatchObject({
      user_id: null,
      reference_id: null,
    });
    expect(await linksOf(h, String(first.body.client_id))).toEqual([mcp]);
    expect((await register(h, cursorRegistration(), headers)).status).toBe(201);
    expect(await register(h, cursorRegistration(), headers)).toMatchObject({
      status: 401,
      body: { error: "invalid_token" },
    });
  });

  it("doesn't let a signed-in person who isn't an admin register without a token", async () => {
    const person = await signedIn(h, "someone@example.com", "203.0.113.140");
    const response = await person.request("POST", "/api/auth/oauth2/register", {
      json: cursorRegistration(),
    });
    expect([401, 403]).toContain(response.status);
    const { rows } = await h.sql(
      "select count(*)::int as n from oauth_clients where name = 'Cursor'",
    );
    const before = (rows[0] as { n: number }).n;
    expect(
      (await person.request("POST", "/api/auth/oauth2/register", { json: cursorRegistration() }))
        .status,
    ).not.toBe(201);
    const after = await h.sql("select count(*)::int as n from oauth_clients where name = 'Cursor'");
    expect((after.rows[0] as { n: number }).n).toBe(before);
  });

  it("refuses an expired token", async () => {
    const value = await token(5, new Date(Date.now() - 1000));
    expect(
      (await register(h, cursorRegistration(), { authorization: `Bearer ${value}` })).status,
    ).toBe(401);
  });

  it("refuses client credentials without spending the token", async () => {
    const value = await token(1);
    const headers = { authorization: `Bearer ${value}` };
    expect(
      await register(
        h,
        cursorRegistration({
          grant_types: ["client_credentials"],
          token_endpoint_auth_method: "client_secret_basic",
        }),
        headers,
      ),
    ).toMatchObject({ status: 400, body: { error: "invalid_client_metadata" } });
    expect((await register(h, cursorRegistration(), headers)).status).toBe(201);
  });
});
