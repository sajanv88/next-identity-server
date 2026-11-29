// Token exchange (RFC 8693) through the real createAuth() configuration and the provisioning
// script that writes the policies: an MCP server trades the token it was sent for one meant
// for the API it calls, and nothing its policy doesn't name.
import { createHash, randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { parseProvisionFile, provision } from "../../../scripts/provision-core";
import { authorizationServerMetadataResponse } from "./discovery";
import { APP_ORIGIN, BASE_URL, createHarness, linkIn, testOAuth } from "./test-harness";
import { actorChain } from "./token-exchange";
import {
  ACCESS_TOKEN_TYPE,
  TOKEN_EXCHANGE_GRANT,
  tokenExchangePolicyOf,
} from "./token-exchange-policy";

type Harness = Awaited<ReturnType<typeof createHarness>>;
type Browser = ReturnType<Harness["browser"]>;
type Credentials = { clientId: string; secret: string };

const mcp = "https://mcp.localtest.me/mcp";
const api = "https://api.localtest.me";
const other = "https://other.localtest.me";
const oauth = testOAuth({
  resources: [mcp, api, other],
  mcpResources: [mcp],
  apiScopes: ["tools", "crm:read", "crm:write"],
});
const adminEmail = "ops@localtest.me";
const redirectUri = `${APP_ORIGIN}/agent/callback`;

const clients = [
  // The app the person signs in to, which calls the MCP server with their token.
  {
    type: "web",
    name: "Agent",
    redirectUris: [redirectUri],
    firstParty: true,
    scopes: ["tools", "crm:read", "crm:write"],
    resources: [mcp],
  },
  // The MCP server's own client: tokens for it become tokens for the API, read only. It may get
  // tokens for `other` as itself, but its policy doesn't let it exchange for them.
  {
    type: "machine",
    name: "MCP server",
    scopes: ["crm:read"],
    resources: [api, other],
    tokenExchange: [{ from: mcp, to: [api], scopes: ["crm:read"] }],
  },
  { type: "machine", name: "No policy", scopes: ["crm:read"], resources: [api] },
  // Two more hops, to pass a token along until `act` is too deep.
  {
    type: "machine",
    name: "API",
    scopes: ["crm:read"],
    resources: [other],
    tokenExchange: [{ from: api, to: [other], scopes: ["crm:read"] }],
  },
  {
    type: "machine",
    name: "Other",
    scopes: ["crm:read"],
    resources: [api],
    tokenExchange: [{ from: other, to: [api], scopes: ["crm:read"] }],
  },
];

function claimsOf(token: string): Record<string, unknown> {
  const [, payload = ""] = token.split(".");
  return JSON.parse(Buffer.from(payload, "base64url").toString()) as Record<string, unknown>;
}

describe("token exchange", () => {
  let h: Harness;
  let person: Browser;
  const credentials = new Map<string, Credentials>();
  let subjectToken: string;

  function as(name: string): Credentials {
    const found = credentials.get(name);
    if (!found) throw new Error(`no client ${name}`);
    return found;
  }

  let nextIp = 1;
  async function exchange(client: Credentials, form: Record<string, string>) {
    const response = await h
      .browser(`198.51.100.${nextIp++}`)
      .request("POST", "/api/auth/oauth2/token", {
        form: {
          grant_type: TOKEN_EXCHANGE_GRANT,
          subject_token_type: ACCESS_TOKEN_TYPE,
          resource: api,
          ...form,
        },
        headers: {
          authorization: `Basic ${Buffer.from(`${client.clientId}:${client.secret}`).toString("base64")}`,
        },
      });
    return {
      status: response.status,
      body: (await response.json()) as Record<string, unknown> & {
        access_token?: string;
        error?: string;
      },
    };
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
      file: parseProvisionFile({ clients }),
      oauth,
    });
    for (const result of results) {
      credentials.set(result.name, {
        clientId: result.clientId,
        secret: result.clientSecret ?? "",
      });
    }

    person = h.browser("203.0.113.150");
    await person.request("POST", "/api/auth/sign-up/email", {
      json: { email: "person@localtest.me", password: "correct horse battery staple", name: "P" },
    });
    await person.request("GET", linkIn(h.emails.at(-1)));

    // The person signs in to the agent, which gets a token for the MCP server.
    const verifier = randomBytes(32).toString("base64url");
    const agent = as("Agent");
    const authorize = await person.request(
      "GET",
      `/api/auth/oauth2/authorize?${new URLSearchParams({
        response_type: "code",
        client_id: agent.clientId,
        redirect_uri: redirectUri,
        scope: "openid tools crm:read",
        state: "s",
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
        code_challenge_method: "S256",
        resource: mcp,
      })}`,
    );
    const code = new URL(authorize.headers.get("location") ?? "").searchParams.get("code") ?? "";
    const token = await person.request("POST", "/api/auth/oauth2/token", {
      form: {
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        code_verifier: verifier,
        resource: mcp,
      },
      headers: {
        authorization: `Basic ${Buffer.from(`${agent.clientId}:${agent.secret}`).toString("base64")}`,
      },
    });
    subjectToken = String(((await token.json()) as { access_token?: string }).access_token);
    // With openid, its audience is the MCP server and userinfo.
    expect(claimsOf(subjectToken).aud).toContain(mcp);
  });

  it("is in discovery, and provisioning gives the policy and the grant to its clients only", async () => {
    const metadata = await authorizationServerMetadataResponse(
      h.auth,
      new Request(`${BASE_URL}/.well-known/oauth-authorization-server`),
    );
    expect(
      ((await metadata.json()) as { grant_types_supported: string[] }).grant_types_supported,
    ).toContain(TOKEN_EXCHANGE_GRANT);

    const { rows } = await h.sql(
      "select name, grant_types, metadata from oauth_clients where name in ('MCP server', 'No policy') order by name",
    );
    const [server, none] = rows as { grant_types: string[]; metadata: unknown }[];
    expect(server?.grant_types).toEqual(["client_credentials", TOKEN_EXCHANGE_GRANT]);
    expect(tokenExchangePolicyOf(server?.metadata)).toEqual([
      { from: mcp, to: [api], scopes: ["crm:read"] },
    ]);
    expect(none?.grant_types).toEqual(["client_credentials"]);
    expect(tokenExchangePolicyOf(none?.metadata)).toEqual([]);
  });

  it("trades the person's token for one for the API, acting as the MCP server", async () => {
    const { status, body } = await exchange(as("MCP server"), { subject_token: subjectToken });
    expect(status).toBe(200);
    expect(body).toMatchObject({
      issued_token_type: ACCESS_TOKEN_TYPE,
      token_type: "Bearer",
      scope: "crm:read",
    });
    expect(body.refresh_token).toBeUndefined();
    expect(body.id_token).toBeUndefined();
    const claims = claimsOf(String(body.access_token));
    const subject = claimsOf(subjectToken);
    expect(claims).toMatchObject({
      aud: api,
      sub: subject.sub,
      sid: subject.sid,
      scope: "crm:read",
      act: { sub: as("MCP server").clientId },
    });
    expect(claims.azp ?? claims.client_id).toBe(as("MCP server").clientId);
  });

  it("refuses wider scopes, another API, and a client without a policy", async () => {
    const server = as("MCP server");
    expect(
      await exchange(server, { subject_token: subjectToken, scope: "crm:write" }),
    ).toMatchObject({ status: 400, body: { error: "invalid_scope" } });
    expect(await exchange(server, { subject_token: subjectToken, scope: "tools" })).toMatchObject({
      status: 400,
      body: { error: "invalid_scope" },
    });
    expect(await exchange(server, { subject_token: subjectToken, resource: other })).toMatchObject({
      status: 400,
      body: { error: "invalid_target" },
    });
    expect(await exchange(as("No policy"), { subject_token: subjectToken })).toMatchObject({
      status: 400,
      body: { error: "unauthorized_client" },
    });
  });

  it("refuses a token for another API, a token it doesn't know, and odd requests", async () => {
    const server = as("MCP server");
    const forApi = String(
      (await exchange(server, { subject_token: subjectToken })).body.access_token,
    );
    // The MCP server may exchange tokens for itself, not tokens for the API.
    expect(await exchange(server, { subject_token: forApi })).toMatchObject({
      status: 400,
      body: { error: "invalid_grant" },
    });
    expect(await exchange(server, { subject_token: "not-a-token" })).toMatchObject({
      status: 400,
      body: { error: "invalid_grant" },
    });
    expect(
      await exchange(server, {
        subject_token: subjectToken,
        subject_token_type: "urn:ietf:params:oauth:token-type:id_token",
      }),
    ).toMatchObject({ status: 400, body: { error: "invalid_request" } });
    expect(
      await exchange(server, {
        subject_token: subjectToken,
        actor_token: "x",
        actor_token_type: ACCESS_TOKEN_TYPE,
      }),
    ).toMatchObject({ status: 400, body: { error: "invalid_request" } });
    expect(await exchange(server, { subject_token: subjectToken, audience: other })).toMatchObject({
      status: 400,
      body: { error: "invalid_target" },
    });
  });

  it("refuses a client that doesn't prove who it is", async () => {
    const response = await h.browser("198.51.100.250").request("POST", "/api/auth/oauth2/token", {
      form: {
        grant_type: TOKEN_EXCHANGE_GRANT,
        client_id: as("MCP server").clientId,
        subject_token: subjectToken,
        subject_token_type: ACCESS_TOKEN_TYPE,
        resource: api,
      },
    });
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(((await response.json()) as { error?: string }).error).toBe("invalid_client");
  });

  it("nests act through each client, and refuses past three", async () => {
    const hop1 = String(
      (await exchange(as("MCP server"), { subject_token: subjectToken })).body.access_token,
    );
    const hop2 = await exchange(as("API"), { subject_token: hop1, resource: other });
    expect(hop2.status).toBe(200);
    expect(claimsOf(String(hop2.body.access_token)).act).toEqual({
      sub: as("API").clientId,
      act: { sub: as("MCP server").clientId },
    });
    const hop3 = await exchange(as("Other"), { subject_token: String(hop2.body.access_token) });
    expect(hop3.status).toBe(200);
    expect(
      await exchange(as("API"), { subject_token: String(hop3.body.access_token), resource: other }),
    ).toMatchObject({ status: 400, body: { error: "invalid_request" } });
  });

  it("works out act, and refuses one that isn't a chain of clients", () => {
    expect(actorChain("a", undefined)).toEqual({ sub: "a" });
    expect(actorChain("b", { sub: "a" })).toEqual({ sub: "b", act: { sub: "a" } });
    expect(actorChain("d", { sub: "c", act: { sub: "b", act: { sub: "a" } } })).toBeUndefined();
    expect(actorChain("b", { name: "a" })).toBeUndefined();
    expect(actorChain("b", "a")).toBeUndefined();
  });

  it("ends with the person's session: no more exchanges, and the exchanged token goes inactive", async () => {
    const server = as("MCP server");
    const exchanged = String(
      (await exchange(server, { subject_token: subjectToken })).body.access_token,
    );
    const introspect = async () => {
      const response = await h
        .browser("198.51.100.251")
        .request("POST", "/api/auth/oauth2/introspect", {
          form: { token: exchanged },
          headers: {
            authorization: `Basic ${Buffer.from(`${server.clientId}:${server.secret}`).toString("base64")}`,
          },
        });
      return ((await response.json()) as { active?: boolean }).active;
    };
    expect(await introspect()).toBe(true);

    await person.request("POST", "/api/auth/sign-out", { json: {} });
    expect(await exchange(server, { subject_token: subjectToken })).toMatchObject({
      status: 400,
      body: { error: "invalid_grant" },
    });
    expect(await introspect()).toBe(false);
  });
});

describe("token exchange policies in the provisioning file", () => {
  it("must name the server's APIs and scopes, and APIs the client may get tokens for", async () => {
    const h = await createHarness({ oauth });
    await h.auth.api.signUpEmail({
      body: { email: adminEmail, password: "ops admin passphrase", name: "Ops" },
    });
    await h.sql("update users set role = 'admin', email_verified = true where email = $1", [
      adminEmail,
    ]);
    const run = (tokenExchange: unknown, resources = [api]) =>
      provision(h.auth, h.database, {
        adminEmail,
        file: parseProvisionFile({
          clients: [
            { type: "machine", name: "Server", scopes: ["crm:read"], resources, tokenExchange },
          ],
        }),
        oauth,
      });
    await expect(
      run([{ from: "https://gone.localtest.me", to: [api], scopes: ["crm:read"] }]),
    ).rejects.toThrow(/from "https:\/\/gone.localtest.me" isn't in OAUTH_RESOURCES/);
    await expect(run([{ from: mcp, to: [other], scopes: ["crm:read"] }])).rejects.toThrow(
      /to "https:\/\/other.localtest.me" must be in its resources too/,
    );
    await expect(run([{ from: mcp, to: [api], scopes: ["admin"] }])).rejects.toThrow(
      /scope "admin" isn't in OAUTH_API_SCOPES/,
    );

    // Written, then taken out of the file again: the policy and the grant go.
    await run([{ from: mcp, to: [api], scopes: ["crm:read"] }]);
    await run([]);
    const { rows } = await h.sql(
      "select grant_types, metadata from oauth_clients where name = 'Server'",
    );
    const [row] = rows as { grant_types: string[]; metadata: unknown }[];
    expect(row?.grant_types).toEqual(["client_credentials"]);
    expect(tokenExchangePolicyOf(row?.metadata)).toEqual([]);
  });
});
