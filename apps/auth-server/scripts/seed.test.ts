// The seed against the real auth configuration (PGlite): what it makes, and that a second run
// makes nothing new.
import { beforeAll, describe, expect, it } from "vitest";
import { createHarness } from "@/shared/auth/test-harness";
import {
  MANAGEMENT_SCOPES,
  managementResource,
  ORGANIZATION_SCOPES,
} from "@/shared/config/management";
import { parseProvisionFile, provision } from "./provision-core";
import {
  exampleManagementClient,
  exampleMcpClient,
  exampleMcpResources,
  SeedError,
  seed,
} from "./seed-core";

type Harness = Awaited<ReturnType<typeof createHarness>>;

const redirectUri = "http://app.localtest.me:3001/oidc/callback";
const postLogoutRedirectUri = "http://app.localtest.me:3001/";
const input = {
  admin: { email: "admin@localtest.me", password: "seed admin passphrase", name: "Admin" },
  client: { name: "Example app", redirectUri, postLogoutRedirectUri },
};

describe("the seed", () => {
  let h: Harness;
  let clientId = "";

  beforeAll(async () => {
    h = await createHarness();
  });

  it("makes a confirmed admin and a public PKCE client, and leaves no session", async () => {
    const result = await seed(h.auth, h.database, input);
    expect(result.admin).toEqual({ email: "admin@localtest.me", status: "created" });
    expect(result.client.status).toBe("created");
    clientId = result.client.clientId;

    const { rows: users } = await h.sql("select role, email_verified from users where email = $1", [
      "admin@localtest.me",
    ]);
    expect(users).toEqual([{ role: "admin", email_verified: true }]);
    const { rows: clients } = await h.sql(
      "select name, redirect_uris, post_logout_redirect_uris, enable_end_session, token_endpoint_auth_method, require_pkce, grant_types, client_secret from oauth_clients",
    );
    expect(clients).toEqual([
      {
        name: "Example app",
        redirect_uris: [redirectUri],
        post_logout_redirect_uris: [postLogoutRedirectUri],
        enable_end_session: true,
        token_endpoint_auth_method: "none",
        require_pkce: true,
        grant_types: ["authorization_code", "refresh_token"],
        client_secret: null,
      },
    ]);
    const { rows: sessions } = await h.sql("select 1 from sessions");
    expect(sessions).toEqual([]);
  });

  it("run again, finds both instead of making them twice", async () => {
    expect(await seed(h.auth, h.database, input)).toEqual({
      admin: { email: "admin@localtest.me", status: "existing" },
      client: { clientId, status: "existing" },
    });
    const { rows } = await h.sql("select count(*)::int as n from oauth_clients");
    expect(rows).toEqual([{ n: 1 }]);
  });

  it("adds the post-logout address to an example client seeded before it had one", async () => {
    await h.sql(
      "update oauth_clients set post_logout_redirect_uris = null, enable_end_session = null where client_id = $1",
      [clientId],
    );
    expect((await seed(h.auth, h.database, input)).client).toEqual({ clientId, status: "updated" });
    const { rows } = await h.sql(
      "select post_logout_redirect_uris, enable_end_session from oauth_clients where client_id = $1",
      [clientId],
    );
    expect(rows).toEqual([
      { post_logout_redirect_uris: [postLogoutRedirectUri], enable_end_session: true },
    ]);
    expect((await seed(h.auth, h.database, input)).client.status).toBe("existing");
  });

  it("the admin it makes can sign in with the password given", async () => {
    const response = await h.browser("203.0.113.170").request("POST", "/api/auth/sign-in/email", {
      json: { email: "admin@localtest.me", password: input.admin.password },
    });
    expect(response.status).toBe(200);
  });

  it("says so when the admin exists with another password", async () => {
    await expect(
      seed(h.auth, h.database, {
        ...input,
        admin: { ...input.admin, password: "not the admin's password" },
      }),
    ).rejects.toThrow(SeedError);
  });
});

describe("the example MCP server's client", () => {
  it("is provisioned with a token exchange policy from its MCP API to its orders API", async () => {
    const origin = "http://mcp.localtest.me:3004";
    const { mcp, orders } = exampleMcpResources(origin);
    const h = await createHarness({
      oauth: {
        resources: [mcp, orders],
        resourceLifetimes: {},
        mcpResources: [mcp],
        apiScopes: ["orders:read"],
        mcpClientHosts: { allowed: "none" },
        clientRegistration: "open",
        organizationApi: false,
      },
    });
    await seed(h.auth, h.database, input);
    const [client] = await provision(h.auth, h.database, {
      adminEmail: input.admin.email,
      file: parseProvisionFile({ clients: [exampleMcpClient(origin)] }),
      oauth: h.env.oauth,
    });
    expect(client).toMatchObject({ name: "Example MCP server", status: "created" });
    expect(client?.clientSecret).toEqual(expect.any(String));
    const { rows } = await h.sql(
      "select grant_types, metadata from oauth_clients where name = 'Example MCP server'",
    );
    expect(rows[0]).toMatchObject({
      grant_types: ["client_credentials", "urn:ietf:params:oauth:grant-type:token-exchange"],
      metadata: { token_exchange: [{ from: mcp, to: [orders], scopes: ["orders:read"] }] },
    });
  });
});

describe("the example operator console", () => {
  it("gets the organization API's scopes too when that API is on", async () => {
    const resource = managementResource("http://auth.localtest.me:3000");
    const h = await createHarness({
      oauth: {
        resources: [resource],
        resourceLifetimes: {},
        mcpResources: [],
        apiScopes: [...Object.values(MANAGEMENT_SCOPES), ...Object.values(ORGANIZATION_SCOPES)],
        mcpClientHosts: { allowed: "none" },
        clientRegistration: "off",
        managementResource: resource,
        organizationApi: true,
      },
    });
    await seed(h.auth, h.database, input);
    const [client] = await provision(h.auth, h.database, {
      adminEmail: input.admin.email,
      file: parseProvisionFile({ clients: [exampleManagementClient(resource, true)] }),
      oauth: h.env.oauth,
    });
    expect(client).toMatchObject({ name: "Example operator console", status: "created" });
    const { rows } = await h.sql(
      "select scopes from oauth_clients where name = 'Example operator console'",
    );
    expect((rows[0] as { scopes?: string[] } | undefined)?.scopes).toEqual(
      expect.arrayContaining([
        ...Object.values(MANAGEMENT_SCOPES),
        ...Object.values(ORGANIZATION_SCOPES),
      ]),
    );
  });
});
