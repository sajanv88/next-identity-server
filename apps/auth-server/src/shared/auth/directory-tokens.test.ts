// Directory sync tokens through the real createAuth() configuration: the platform makes,
// replaces and revokes an organization's token through the organization API, and the token
// reaches that organization's directory endpoints only while it's the one in force.
import { randomUUID } from "node:crypto";
import { setPlatformClient } from "@repo/db";
import { beforeAll, describe, expect, it } from "vitest";
import { parseProvisionFile, provision } from "../../../scripts/provision-core";
import {
  MANAGEMENT_SCOPES,
  managementResource,
  ORGANIZATION_DIRECTORY_SCOPE,
  ORGANIZATION_SCOPES,
} from "../config/management";
import { type DirectoryApi, issueDirectoryToken } from "./directory-tokens";
import { BASE_URL, createHarness, testOAuth } from "./test-harness";

type Harness = Awaited<ReturnType<typeof createHarness>>;
type Credentials = { clientId: string; secret: string };
type Body = {
  error: string;
  url: string;
  token: string | { createdAt: string; expiresAt: string; lastUsedAt: string | null } | null;
  expiresAt: string;
  revoked: boolean;
};

const management = managementResource(BASE_URL);
const scopes = [
  MANAGEMENT_SCOPES.read,
  MANAGEMENT_SCOPES.manage,
  ORGANIZATION_SCOPES.manage,
  ORGANIZATION_SCOPES.accounts,
  ORGANIZATION_DIRECTORY_SCOPE,
];
const oauth = testOAuth({
  resources: [management],
  apiScopes: scopes,
  managementResource: management,
  organizationApi: true,
});
const adminEmail = "ops@localtest.me";
const password = "correct horse battery staple";

describe("directory sync tokens", () => {
  let h: Harness;
  let nextIp = 1;
  let platform: string;
  let withoutDirectory: string;
  const acme = randomUUID();
  const globex = randomUUID();

  async function send(
    method: "GET" | "POST",
    path: string,
    headers: Record<string, string>,
    body?: string,
  ) {
    const response = await h.auth.handler(
      new Request(`${BASE_URL}${path}`, {
        method,
        headers: {
          origin: BASE_URL,
          "x-forwarded-for": `192.0.2.${nextIp++}, 10.0.0.2`,
          ...headers,
        },
        ...(body ? { body } : {}),
      }),
    );
    await h.settled();
    const text = await response.text();
    return { status: response.status, body: (text ? JSON.parse(text) : {}) as Body };
  }

  const call = (method: "GET" | "POST", path: string, bearer: string, json?: unknown) =>
    send(
      method,
      `/api/auth/management/organizations${path}`,
      {
        authorization: `Bearer ${bearer}`,
        ...(json ? { "content-type": "application/json" } : {}),
      },
      json ? JSON.stringify(json) : undefined,
    );

  const directory = (scimToken: string) =>
    send("GET", "/api/auth/scim/v2/Users", { authorization: `Bearer ${scimToken}` });

  async function records(organizationId: string) {
    const { rows } = await h.sql(
      "select action::text, actor_client_id from organization_actions where organization_id = $1 and action::text like 'organization.scim%' order by created_at",
      [organizationId],
    );
    return rows as { action: string; actor_client_id: string }[];
  }

  beforeAll(async () => {
    h = await createHarness({
      oauth,
      scim: { tokenSecret: "scim-token-secret-0123456789abcdefghij" },
    });
    await h.auth.api.signUpEmail({ body: { email: adminEmail, password, name: "Ops" } });
    await h.sql("update users set role = 'admin', email_verified = true where email = $1", [
      adminEmail,
    ]);
    const [made] = await provision(h.auth, h.database, {
      adminEmail,
      file: parseProvisionFile({
        clients: [{ type: "machine", name: "Platform", scopes, resources: [management] }],
      }),
      oauth,
    });
    const credentials: Credentials = {
      clientId: made?.clientId ?? "",
      secret: made?.clientSecret ?? "",
    };
    const { rows } = await h.sql("select id from users where email = $1", [adminEmail]);
    await setPlatformClient(h.database, {
      clientId: credentials.clientId,
      updatedBy: (rows[0] as { id: string }).id,
    });
    h.platformClient.clear();
    const basic = `Basic ${Buffer.from(`${credentials.clientId}:${credentials.secret}`).toString("base64")}`;
    const mint = async (scope: string) => {
      const response = await h.auth.handler(
        new Request(`${BASE_URL}/api/auth/oauth2/token`, {
          method: "POST",
          headers: {
            authorization: basic,
            "content-type": "application/x-www-form-urlencoded",
            "x-forwarded-for": `192.0.2.${nextIp++}, 10.0.0.2`,
          },
          body: new URLSearchParams({
            grant_type: "client_credentials",
            resource: management,
            scope,
          }).toString(),
        }),
      );
      return ((await response.json()) as { access_token: string }).access_token;
    };
    platform = await mint(`${ORGANIZATION_SCOPES.manage} ${ORGANIZATION_DIRECTORY_SCOPE}`);
    withoutDirectory = await mint(ORGANIZATION_SCOPES.manage);
    for (const [id, name] of [
      [acme, "Acme"],
      [globex, "Globex"],
    ]) {
      expect((await call("POST", "", platform, { id, name })).status).toBe(201);
    }
  });

  it("needs its own scope, and reaches only the platform's organizations", async () => {
    expect((await call("POST", `/${acme}/scim/token`, withoutDirectory)).status).toBe(403);
    expect((await call("POST", `/${randomUUID()}/scim/token`, platform)).status).toBe(404);
    expect(await call("GET", `/${acme}/scim`, platform)).toMatchObject({
      status: 200,
      body: { url: `${BASE_URL}/api/auth/scim/v2`, token: null },
    });
  });

  it("gives a setup link directory sync only from a token with its scope", async () => {
    expect((await call("POST", `/${acme}/setup-link`, withoutDirectory)).status).toBe(201);
    expect((await call("POST", `/${acme}/setup-link`, platform)).status).toBe(201);
    const { rows } = await h.sql(
      "select directory_sync from organization_setup_links where organization_id = $1 order by created_at",
      [acme],
    );
    expect(rows).toEqual([{ directory_sync: false }, { directory_sync: true }]);
  });

  it("makes a token, shown once, that reaches the organization's directory", async () => {
    const made = await call("POST", `/${acme}/scim/token`, platform);
    expect(made).toMatchObject({ status: 201, body: { url: `${BASE_URL}/api/auth/scim/v2` } });
    const token = made.body.token as string;
    expect(new Date(made.body.expiresAt).getTime()).toBeGreaterThan(Date.now() + 360 * 86_400_000);
    expect((await directory(token)).status).toBe(200);

    const status = await call("GET", `/${acme}/scim`, platform);
    expect(status.body.token).toMatchObject({ expiresAt: made.body.expiresAt });
    expect(JSON.stringify(status.body)).not.toContain(token);
    expect((status.body.token as { lastUsedAt: string | null }).lastUsedAt).not.toBeNull();
    expect(await records(acme)).toEqual([
      { action: "organization.scim_token_create", actor_client_id: expect.any(String) },
    ]);
  });

  it("replaces the token: the earlier one stops at once", async () => {
    const first = (await call("POST", `/${globex}/scim/token`, platform)).body.token as string;
    const second = (await call("POST", `/${globex}/scim/token`, platform)).body.token as string;
    expect((await directory(first)).status).toBe(401);
    expect((await directory(second)).status).toBe(200);
    expect((await records(globex)).map((row) => row.action)).toEqual([
      "organization.scim_token_create",
      "organization.scim_token_rotate",
    ]);
  });

  it("revokes it, and says so only once", async () => {
    const token = (await call("POST", `/${acme}/scim/token`, platform)).body.token as string;
    expect(await call("POST", `/${acme}/scim/token/revoke`, platform)).toMatchObject({
      status: 200,
      body: { revoked: true },
    });
    expect((await directory(token)).status).toBe(401);
    expect((await call("GET", `/${acme}/scim`, platform)).body.token).toBeNull();
    expect((await call("POST", `/${acme}/scim/token/revoke`, platform)).body.revoked).toBe(false);
    expect((await records(acme)).map((row) => row.action)).toEqual([
      "organization.scim_token_create",
      "organization.scim_token_rotate",
      "organization.scim_token_revoke",
    ]);

    // A new one works again, on the same connection.
    const again = (await call("POST", `/${acme}/scim/token`, platform)).body.token as string;
    expect((await directory(again)).status).toBe(200);
    expect((await records(acme)).at(-1)?.action).toBe("organization.scim_token_create");
  });
});

describe("two tokens made at once", () => {
  it("leaves the later one working, rather than each revoking the other's", async () => {
    type Stored = { credentialId: string; status: string; createdAt: Date; expiresAt: Date };
    const credentials: Stored[] = [];
    let made = 0;
    let bothMade: () => void = () => undefined;
    const rotated = new Promise<void>((resolve) => {
      bothMade = resolve;
    });
    const issue = (expiresAt: Date) => {
      const credential = {
        credentialId: `credential-${++made}`,
        status: "active",
        createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, made)),
        expiresAt,
      };
      credentials.push(credential);
      return { credential, token: `token-${made}` };
    };
    issue(new Date(Date.UTC(2027, 0, 1)));
    const api: DirectoryApi = {
      createSCIMManagedConnection: () => Promise.reject(new Error("exists")),
      listSCIMManagedConnections: async () => ({
        connections: [{ connectionId: "connection", status: "active" }],
      }),
      getSCIMManagedConnection: async () => ({
        credentials: credentials.map((credential) => ({ ...credential, lastUsedAt: null })),
      }),
      // Both requests rotate before either lists what to revoke.
      rotateSCIMManagedCredential: async ({ body }) => {
        const issued = issue(body.expiresAt);
        if (made === 3) bothMade();
        await rotated;
        return issued;
      },
      revokeSCIMManagedCredential: async ({ body }) => {
        const credential = credentials.find((c) => c.credentialId === body.credentialId);
        if (credential) credential.status = "revoked";
      },
    };

    await Promise.all([
      issueDirectoryToken(api, "organization", "user:a"),
      issueDirectoryToken(api, "organization", "user:b"),
    ]);
    expect(credentials.map(({ credentialId, status }) => [credentialId, status])).toEqual([
      ["credential-1", "revoked"],
      ["credential-2", "revoked"],
      ["credential-3", "active"],
    ]);
  });

  it("keeps one token even when the later request's clock is behind", async () => {
    type Stored = { credentialId: string; status: string; createdAt: Date; expiresAt: Date };
    const credentials: Stored[] = [
      {
        credentialId: "credential-1",
        status: "active",
        createdAt: new Date(Date.UTC(2026, 0, 1)),
        expiresAt: new Date(Date.UTC(2027, 0, 1)),
      },
    ];
    // A replica whose clock is behind makes its token after the first request has listed.
    const stamps = [Date.UTC(2026, 0, 2, 0, 0, 10), Date.UTC(2026, 0, 2, 0, 0, 5)];
    let listed: () => void = () => undefined;
    const firstListed = new Promise<void>((resolve) => {
      listed = resolve;
    });
    let lists = 0;
    const api: DirectoryApi = {
      createSCIMManagedConnection: () => Promise.reject(new Error("exists")),
      listSCIMManagedConnections: async () => ({
        connections: [{ connectionId: "connection", status: "active" }],
      }),
      getSCIMManagedConnection: async () => {
        const answer = credentials.map((credential) => ({ ...credential, lastUsedAt: null }));
        if (++lists === 1) listed();
        return { credentials: answer };
      },
      rotateSCIMManagedCredential: async ({ body }) => {
        const n = credentials.length + 1;
        const credential = {
          credentialId: `credential-${n}`,
          status: "active",
          createdAt: new Date(stamps[n - 2] ?? 0),
          expiresAt: body.expiresAt,
        };
        credentials.push(credential);
        return { credential, token: `token-${n}` };
      },
      revokeSCIMManagedCredential: async ({ body }) => {
        const credential = credentials.find((c) => c.credentialId === body.credentialId);
        if (credential) credential.status = "revoked";
      },
    };

    const first = issueDirectoryToken(api, "organization", "user:a");
    await firstListed;
    await Promise.all([first, issueDirectoryToken(api, "organization", "user:b")]);
    expect(credentials.filter((credential) => credential.status === "active")).toHaveLength(1);
  });
});
