// MCP clients that sign in with a Client ID Metadata Document, through the real createAuth()
// configuration. The client's host is played by a fetch the CIMD plugin is given in place of
// its Node transport (whose resolve-once and private-address checks are the plugin's own).
import { createHash, randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import type { ServerEnv } from "@/shared/config/env";
import { BASE_URL, createHarness, linkIn, testOAuth } from "./test-harness";

type Harness = Awaited<ReturnType<typeof createHarness>>;
type Browser = ReturnType<Harness["browser"]>;

const password = "correct horse battery staple";
const mcp = "https://mcp.example.com/mcp";
const crm = "https://crm.example.com";
const clientHost = "https://agent.example.com";
const clientId = `${clientHost}/oauth/client.json`;
const redirectUri = `${clientHost}/oauth/callback`;

/** The documents the fake hosts serve, by URL. A test changes them as it needs. */
const documents = new Map<string, unknown>();
const fetched: string[] = [];

async function fakeHost(input: RequestInfo | URL): Promise<Response> {
  const url = input instanceof Request ? input.url : String(input);
  fetched.push(url);
  const document = documents.get(url);
  if (document === undefined) return new Response("not found", { status: 404 });
  const cacheControl = url.endsWith("/fresh.json") ? "no-store" : "max-age=60";
  return Response.json(document, { headers: { "cache-control": cacheControl } });
}

function metadataDocument(overrides: Record<string, unknown> = {}) {
  return {
    client_id: clientId,
    client_name: "Agent",
    redirect_uris: [redirectUri],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
    ...overrides,
  };
}

function oauth(overrides: Partial<ServerEnv["oauth"]> = {}) {
  return testOAuth({
    resources: [mcp, crm],
    mcpResources: [mcp],
    apiScopes: ["tools"],
    mcpClientHosts: { allowed: "hosts", hosts: ["agent.example.com", "*.agents.example.com"] },
    ...overrides,
  });
}

async function signedIn(h: Harness, email: string, ip: string): Promise<Browser> {
  const browser = h.browser(ip);
  await browser.request("POST", "/api/auth/sign-up/email", {
    json: { email, password, name: "Person" },
  });
  await browser.request("GET", linkIn(h.emails.at(-1)));
  return browser;
}

function authorizeQuery(options: { client?: string; resource?: string; verifier: string }) {
  return new URLSearchParams({
    response_type: "code",
    client_id: options.client ?? clientId,
    redirect_uri: redirectUri,
    scope: "openid tools",
    state: "agent-state",
    code_challenge: createHash("sha256").update(options.verifier).digest("base64url"),
    code_challenge_method: "S256",
    resource: options.resource ?? mcp,
  });
}

describe("MCP clients with a Client ID Metadata Document", () => {
  let h: Harness;
  let person: Browser;

  beforeAll(async () => {
    documents.set(clientId, metadataDocument());
    h = await createHarness({ oauth: oauth() }, { fetchClientMetadata: fakeHost });
    person = await signedIn(h, "person@example.com", "203.0.113.120");
  });

  it("signs in through consent, and gets a token for the MCP server", async () => {
    const verifier = randomBytes(32).toString("base64url");
    const authorize = await person.request(
      "GET",
      `/api/auth/oauth2/authorize?${authorizeQuery({ verifier })}`,
    );
    const consent = new URL(authorize.headers.get("location") ?? "", BASE_URL);
    expect({ status: authorize.status, path: consent.pathname }).toEqual({
      status: 302,
      path: "/consent",
    });

    const answer = await person.request("POST", "/api/auth/oauth2/consent", {
      json: { accept: true, oauth_query: consent.search.slice(1) },
    });
    const callback = new URL(String(((await answer.json()) as { url?: string }).url));
    expect(`${callback.origin}${callback.pathname}`).toBe(redirectUri);
    expect(callback.searchParams.get("state")).toBe("agent-state");

    const token = await person.request("POST", "/api/auth/oauth2/token", {
      form: {
        grant_type: "authorization_code",
        code: callback.searchParams.get("code") ?? "",
        redirect_uri: redirectUri,
        client_id: clientId,
        code_verifier: verifier,
        resource: mcp,
      },
    });
    const body = (await token.json()) as { access_token?: string };
    expect({ status: token.status, ok: typeof body.access_token }).toEqual({
      status: 200,
      ok: "string",
    });
    const [, payload = ""] = String(body.access_token).split(".");
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString()) as {
      aud: unknown;
      azp?: string;
      client_id?: string;
    };
    expect([claims.aud].flat()).toContain(mcp);
  });

  it("signs in again once its stored document is refreshed", async () => {
    const fresh = `${clientHost}/oauth/fresh.json`;
    documents.set(fresh, metadataDocument({ client_id: fresh }));
    for (const round of [1, 2]) {
      const verifier = randomBytes(32).toString("base64url");
      const authorize = await person.request(
        "GET",
        `/api/auth/oauth2/authorize?${authorizeQuery({ client: fresh, verifier })}`,
      );
      expect({ round, status: authorize.status }).toEqual({ round, status: 302 });
      expect(new URL(authorize.headers.get("location") ?? "", BASE_URL).pathname).toBe("/consent");
    }
    expect(fetched.filter((url) => url === fresh)).toHaveLength(2);
  });

  it("stores it as discovered, linked to the MCP servers only, never skipping consent", async () => {
    const { rows } = await h.sql(
      "select client_discovery_id, skip_consent, client_credentials_scopes from oauth_clients where client_id = $1",
      [clientId],
    );
    expect(rows[0]).toMatchObject({ client_discovery_id: "cimd" });
    expect((rows[0] as { skip_consent: boolean | null }).skip_consent).not.toBe(true);
    const links = await h.sql(
      "select resource_id from oauth_client_resources where client_id = $1 order by resource_id",
      [clientId],
    );
    expect(links.rows).toEqual([{ resource_id: mcp }]);
  });

  async function authorizeFrom(query: URLSearchParams, browser = person) {
    const response = await browser.request("GET", `/api/auth/oauth2/authorize?${query}`);
    const location = response.headers.get("location");
    return {
      status: response.status,
      location: location ? new URL(location, BASE_URL) : undefined,
      error: undefined as string | undefined,
      description: undefined as string | undefined,
      ...(location
        ? {}
        : await response.json().then((body: { error?: string; error_description?: string }) => ({
            error: body.error,
            description: body.error_description,
          }))),
    };
  }

  it("refuses a token for an API that isn't an MCP server", async () => {
    const verifier = randomBytes(32).toString("base64url");
    const { location } = await authorizeFrom(authorizeQuery({ verifier, resource: crm }));
    expect(`${location?.origin}${location?.pathname}`).toBe(redirectUri);
    expect(location?.searchParams.get("error")).toBe("invalid_target");
  });

  it("refuses a host MCP_CLIENT_HOSTS doesn't list, without fetching anything", async () => {
    const verifier = randomBytes(32).toString("base64url");
    const elsewhere = "https://elsewhere.example.org/client.json";
    documents.set(elsewhere, metadataDocument({ client_id: elsewhere }));
    const before = fetched.length;
    expect(await authorizeFrom(authorizeQuery({ verifier, client: elsewhere }))).toMatchObject({
      status: 400,
      location: undefined,
      error: "invalid_client",
    });
    expect(fetched.length).toBe(before);
  });

  it("refuses a document that names another client_id, on a host the pattern allows", async () => {
    const verifier = randomBytes(32).toString("base64url");
    const url = "https://one.agents.example.com/client.json";
    documents.set(
      url,
      metadataDocument({ client_id: "https://two.agents.example.com/client.json" }),
    );
    expect(await authorizeFrom(authorizeQuery({ verifier, client: url }))).toMatchObject({
      status: 400,
      error: "invalid_client",
    });
  });

  it("refuses a document that asks to skip consent", async () => {
    const verifier = randomBytes(32).toString("base64url");
    const url = "https://bold.agents.example.com/client.json";
    documents.set(
      url,
      metadataDocument({
        client_id: url,
        skip_consent: true,
        redirect_uris: [redirectUri],
      }),
    );
    expect(await authorizeFrom(authorizeQuery({ verifier, client: url }))).toMatchObject({
      status: 400,
      error: "invalid_client",
      description: expect.stringContaining("skip_consent"),
    });
  });

  it("advertises what makes Claude choose a metadata document over registration", async () => {
    // Claude picks CIMD only with both (Anthropic's connector authentication docs).
    const config = (await (
      await person.request("GET", "/.well-known/oauth-authorization-server")
    ).json()) as {
      client_id_metadata_document_supported?: boolean;
      token_endpoint_auth_methods_supported?: string[];
    };
    expect(config.client_id_metadata_document_supported).toBe(true);
    expect(config.token_endpoint_auth_methods_supported).toContain("none");
  });

  it("takes a loopback redirect on any port, as Claude Code's document is written", async () => {
    // Claude Code's own document, as Anthropic serves it, but on a host of this test.
    const url = "https://code.agents.example.com/oauth/claude-code-client-metadata";
    documents.set(url, {
      client_id: url,
      client_name: "Claude Code",
      client_uri: "https://code.agents.example.com",
      redirect_uris: ["http://localhost/callback", "http://127.0.0.1/callback"],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    });
    for (const redirect of ["http://localhost:3118/callback", "http://127.0.0.1:51234/callback"]) {
      const verifier = randomBytes(32).toString("base64url");
      const query = authorizeQuery({ verifier, client: url });
      query.set("redirect_uri", redirect);
      const { location } = await authorizeFrom(query);
      expect(location?.pathname).toBe("/consent");
    }
  });

  it("refuses a discovered client an admin disabled", async () => {
    const verifier = randomBytes(32).toString("base64url");
    await h.sql("update oauth_clients set disabled = true where client_id = $1", [clientId]);
    const refused = await authorizeFrom(authorizeQuery({ verifier }));
    await h.sql("update oauth_clients set disabled = false where client_id = $1", [clientId]);
    expect(refused.location?.pathname).not.toBe("/consent");
    expect(refused.status === 400 || refused.location?.searchParams.has("error")).toBe(true);
  });
});

describe("with MCP_CLIENT_HOSTS empty", () => {
  it("refuses a URL client_id, and a client discovered before it was turned off", async () => {
    documents.set(clientId, metadataDocument());
    const on = await createHarness({ oauth: oauth() }, { fetchClientMetadata: fakeHost });
    const person = await signedIn(on, "before@example.com", "203.0.113.130");
    const verifier = randomBytes(32).toString("base64url");
    const first = await person.request(
      "GET",
      `/api/auth/oauth2/authorize?${authorizeQuery({ verifier })}`,
    );
    expect(new URL(first.headers.get("location") ?? "", BASE_URL).pathname).toBe("/consent");

    // The same database, restarted with CIMD off.
    const { createAuth } = await import("./auth-config");
    const off = createAuth({
      env: { ...on.env, oauth: oauth({ mcpClientHosts: { allowed: "none" } }) },
      database: on.database,
      sendEmail: on.sendEmail,
      fetchClientMetadata: fakeHost,
    });
    const cookie = [...person.jar].map(([name, value]) => `${name}=${value}`).join("; ");
    const again = await off.handler(
      new Request(`${BASE_URL}/api/auth/oauth2/authorize?${authorizeQuery({ verifier })}`, {
        headers: { cookie, "x-forwarded-for": "203.0.113.130, 10.0.0.2" },
        redirect: "manual",
      }),
    );
    // The plugin fails closed: without its discovery, the stored client isn't one.
    const refused = new URL(again.headers.get("location") ?? "", BASE_URL);
    expect(refused.pathname).toBe("/login");
    expect(refused.searchParams.get("error")).toBe("invalid_client");
  });
});
