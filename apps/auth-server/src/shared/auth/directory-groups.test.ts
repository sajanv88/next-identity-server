// Directory groups through the real createAuth() configuration: a company's directory pushes
// users and groups over SCIM, and the platform reads them through the organization API, one
// organization's at a time, as the account list shows accounts.
import { randomUUID } from "node:crypto";
import { setPlatformClient } from "@repo/db";
import { beforeAll, describe, expect, it } from "vitest";
import { parseProvisionFile, provision } from "../../../scripts/provision-core";
import {
  managementResource,
  ORGANIZATION_DIRECTORY_SCOPE,
  ORGANIZATION_SCOPES,
} from "../config/management";
import { BASE_URL, createHarness, testOAuth } from "./test-harness";

type Harness = Awaited<ReturnType<typeof createHarness>>;
type Group = { id: string; name: string; externalId: string | null; members: number };
type Body = {
  error?: string;
  id?: string;
  token?: string;
  groups?: Group[];
  group?: Group;
  accounts?: { id: string; email: string }[];
  page?: number;
  pageCount?: number;
  total?: number;
};

const management = managementResource(BASE_URL);
const scopes = [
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
const USER_SCHEMA = "urn:ietf:params:scim:schemas:core:2.0:User";
const GROUP_SCHEMA = "urn:ietf:params:scim:schemas:core:2.0:Group";

describe("directory groups, for the platform", () => {
  let h: Harness;
  let nextIp = 1;
  let accounts: string;
  let withoutAccounts: string;
  const acme = randomUUID();
  const globex = randomUUID();
  const scimTokens = new Map<string, string>();
  const scimIds = new Map<string, string>();
  const userIds = new Map<string, string>();
  let engineering = "";

  async function send(
    method: string,
    path: string,
    headers: Record<string, string>,
    body?: unknown,
  ) {
    const response = await h.auth.handler(
      new Request(`${BASE_URL}${path}`, {
        method,
        headers: {
          origin: BASE_URL,
          "x-forwarded-for": `192.0.2.${nextIp++}, 10.0.0.2`,
          ...headers,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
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
      json,
    );

  const scim = (organization: string, path: string, body: unknown) =>
    send(
      "POST",
      `/api/auth/scim/v2${path}`,
      {
        authorization: `Bearer ${scimTokens.get(organization)}`,
        "content-type": "application/scim+json",
      },
      body,
    );

  async function pushUser(organization: string, email: string) {
    const made = await scim(organization, "/Users", {
      schemas: [USER_SCHEMA],
      userName: email,
      name: { givenName: email.split("@")[0], familyName: "Directory" },
      emails: [{ value: email, primary: true, type: "work" }],
      active: true,
    });
    expect(made.status).toBe(201);
    scimIds.set(email, made.body.id ?? "");
    const { rows } = await h.sql("select id from users where email = $1", [email]);
    userIds.set(email, (rows[0] as { id: string }).id);
  }

  async function pushGroup(organization: string, name: string, members: string[]) {
    const made = await scim(organization, "/Groups", {
      schemas: [GROUP_SCHEMA],
      displayName: name,
      externalId: `ext-${name.toLowerCase()}`,
      members: members.map((email) => ({ value: scimIds.get(email) })),
    });
    expect(made.status).toBe(201);
    return made.body.id ?? "";
  }

  beforeAll(async () => {
    h = await createHarness({
      oauth,
      scim: { tokenSecret: "scim-token-secret-0123456789abcdefghij" },
    });
    await h.auth.api.signUpEmail({
      body: { email: adminEmail, password: "correct horse battery staple", name: "Ops" },
    });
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
    const { rows } = await h.sql("select id from users where email = $1", [adminEmail]);
    await setPlatformClient(h.database, {
      clientId: made?.clientId ?? "",
      updatedBy: (rows[0] as { id: string }).id,
    });
    h.platformClient.clear();
    const basic = `Basic ${Buffer.from(`${made?.clientId}:${made?.clientSecret}`).toString("base64")}`;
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
    const platform = await mint(scopes.join(" "));
    accounts = await mint(ORGANIZATION_SCOPES.accounts);
    withoutAccounts = await mint(ORGANIZATION_SCOPES.manage);

    for (const [id, name, domain] of [
      [acme, "Acme", "acme.example"],
      [globex, "Globex", "globex.example"],
    ] as const) {
      expect((await call("POST", "", platform, { id, name, domains: [domain] })).status).toBe(201);
      await h.sql(
        "update organization_domains set verified_at = now() where organization_id = $1",
        [id],
      );
      scimTokens.set(id, (await call("POST", `/${id}/scim/token`, platform)).body.token ?? "");
    }

    for (const email of ["ada@acme.example", "bob@acme.example", "cy@acme.example"]) {
      await pushUser(acme, email);
    }
    await pushUser(globex, "gus@globex.example");
    engineering = await pushGroup(acme, "Engineering", [
      "ada@acme.example",
      "bob@acme.example",
      "cy@acme.example",
    ]);
    await pushGroup(acme, "Finance", ["bob@acme.example"]);
    await pushGroup(globex, "Engineering", ["gus@globex.example"]);
    // Made an admin after the directory pushed them: the organization no longer manages them.
    await h.sql("update users set role = 'admin' where email = 'cy@acme.example'");
  });

  it("lists one organization's groups by name, with how many each holds", async () => {
    const listed = await call("GET", `/${acme}/groups`, accounts);
    expect(listed).toMatchObject({ status: 200, body: { page: 1, pageCount: 1, total: 2 } });
    expect(listed.body.groups?.map((g) => [g.name, g.members, g.externalId])).toEqual([
      ["Engineering", 3, "ext-engineering"],
      ["Finance", 1, "ext-finance"],
    ]);
  });

  it("lists a group's members as the account list shows them: never an admin's", async () => {
    const members = await call("GET", `/${acme}/groups/${engineering}/members`, accounts);
    expect(members).toMatchObject({
      status: 200,
      body: { group: { name: "Engineering" }, total: 2 },
    });
    expect(members.body.accounts?.map((a) => a.email).sort()).toEqual([
      "ada@acme.example",
      "bob@acme.example",
    ]);
  });

  it("lists the groups a managed account is in", async () => {
    const bob = await call(
      "GET",
      `/${acme}/accounts/${userIds.get("bob@acme.example")}/groups`,
      accounts,
    );
    expect(bob.body.groups?.map((g) => g.name)).toEqual(["Engineering", "Finance"]);
    const cy = await call(
      "GET",
      `/${acme}/accounts/${userIds.get("cy@acme.example")}/groups`,
      accounts,
    );
    expect(cy).toMatchObject({ status: 403, body: { error: "admin_account" } });
  });

  it("reaches one organization's groups and accounts only, with the accounts scope", async () => {
    expect((await call("GET", `/${acme}/groups`, withoutAccounts)).status).toBe(403);
    expect((await call("GET", `/${randomUUID()}/groups`, accounts)).status).toBe(404);
    // Acme's group under Globex, and Globex's person under Acme, are as good as none.
    expect((await call("GET", `/${globex}/groups/${engineering}/members`, accounts)).status).toBe(
      404,
    );
    expect(
      (await call("GET", `/${acme}/accounts/${userIds.get("gus@globex.example")}/groups`, accounts))
        .status,
    ).toBe(404);
    expect((await call("GET", `/${acme}/groups/not-an-id/members`, accounts)).status).toBe(400);
  });
});
