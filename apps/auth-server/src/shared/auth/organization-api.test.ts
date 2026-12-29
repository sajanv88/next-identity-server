// The organization API through the real createAuth() configuration and the provisioning script:
// the platform's own client manages its organizations and their domains, and acts at once on
// the accounts they manage, and on nothing else. DNS is played by a stub.
import { randomUUID } from "node:crypto";
import { setPlatformClient } from "@repo/db";
import { beforeAll, describe, expect, it } from "vitest";
import { parseProvisionFile, provision } from "../../../scripts/provision-core";
import { MANAGEMENT_SCOPES, managementResource, ORGANIZATION_SCOPES } from "../config/management";
import { organizationDomainRecord } from "./organization-domains";
import { BASE_URL, createHarness, linkIn, testOAuth } from "./test-harness";

type Harness = Awaited<ReturnType<typeof createHarness>>;
type Credentials = { clientId: string; secret: string };

const management = managementResource(BASE_URL);
const scopes = [
  MANAGEMENT_SCOPES.read,
  MANAGEMENT_SCOPES.manage,
  ORGANIZATION_SCOPES.manage,
  ORGANIZATION_SCOPES.accounts,
];
const oauth = testOAuth({
  resources: [management],
  apiScopes: scopes,
  managementResource: management,
  organizationApi: true,
});
const adminEmail = "ops@localtest.me";
const password = "correct horse battery staple";
const all = `${ORGANIZATION_SCOPES.manage} ${ORGANIZATION_SCOPES.accounts}`;

const clients = [
  { type: "machine", name: "Platform", scopes, resources: [management] },
  // Same scopes, another client: refused, whatever it holds.
  { type: "machine", name: "Impostor", scopes, resources: [management] },
];

/** What the API answers, loosely: each test reads the part it asked for. */
type Body = {
  error: string;
  organization: {
    id: string;
    name: string;
    requireSso: boolean;
    requireTwoFactor: boolean;
    domains: { domain: string; verified: boolean; record: { name: string; value: string } }[];
  };
  missing: string[];
  accounts: { email: string }[];
  account: Record<string, unknown>;
  total: number;
  deleted: boolean;
};

function basic({ clientId, secret }: Credentials) {
  return `Basic ${Buffer.from(`${clientId}:${secret}`).toString("base64")}`;
}

describe("organization API", () => {
  let h: Harness;
  const credentials = new Map<string, Credentials>();
  const txt = new Map<string, string[][]>();
  const people = new Map<string, string>();
  let nextIp = 1;
  let platform: string;
  let impostor: string;

  const acme = randomUUID();
  const globex = randomUUID();

  async function request(
    method: "GET" | "POST",
    path: string,
    options: { json?: unknown; form?: Record<string, string>; headers?: Record<string, string> },
  ) {
    const headers = new Headers({
      origin: BASE_URL,
      "x-forwarded-for": `192.0.2.${nextIp++}, 10.0.0.2`,
      ...options.headers,
    });
    let body: string | undefined;
    if (options.json !== undefined) {
      headers.set("content-type", "application/json");
      body = JSON.stringify(options.json);
    } else if (options.form) {
      headers.set("content-type", "application/x-www-form-urlencoded");
      body = new URLSearchParams(options.form).toString();
    }
    const response = await h.auth.handler(
      new Request(`${BASE_URL}${path}`, { method, headers, ...(body ? { body } : {}) }),
    );
    await h.settled();
    return response;
  }

  async function token(name: string, scope: string) {
    const credential = credentials.get(name);
    if (!credential) throw new Error(`no client ${name}`);
    const response = await request("POST", "/api/auth/oauth2/token", {
      form: { grant_type: "client_credentials", resource: management, scope },
      headers: { authorization: basic(credential) },
    });
    const body = (await response.json()) as { access_token?: string };
    if (!body.access_token) throw new Error(`no token for ${name}`);
    return body.access_token;
  }

  async function call(
    method: "GET" | "POST",
    path: string,
    bearer: string,
    json?: Record<string, unknown>,
    actingUser?: string,
  ) {
    const response = await request(method, `/api/auth/management/organizations${path}`, {
      ...(json ? { json } : {}),
      headers: {
        authorization: `Bearer ${bearer}`,
        ...(actingUser ? { "x-acting-user": actingUser } : {}),
      },
    });
    const text = await response.text();
    return {
      status: response.status,
      body: (text ? JSON.parse(text) : {}) as Body,
    };
  }

  async function signUp(email: string) {
    const browser = h.browser(`203.0.113.${nextIp++}`);
    await browser.request("POST", "/api/auth/sign-up/email", {
      json: { email, password, name: email.split("@")[0] },
    });
    await browser.request("GET", linkIn(h.emails.at(-1)));
    const { rows } = await h.sql("select id from users where email = $1", [email]);
    people.set(email, (rows[0] as { id: string }).id);
    return browser;
  }

  const id = (email: string) => people.get(email) ?? "";

  beforeAll(async () => {
    h = await createHarness({ oauth }, { resolveTxt: async (name) => txt.get(name) ?? [] });
    await h.auth.api.signUpEmail({ body: { email: adminEmail, password, name: "Ops" } });
    await h.sql("update users set role = 'admin', email_verified = true where email = $1", [
      adminEmail,
    ]);
    for (const result of await provision(h.auth, h.database, {
      adminEmail,
      file: parseProvisionFile({ clients }),
      oauth,
    })) {
      credentials.set(result.name, {
        clientId: result.clientId,
        secret: result.clientSecret ?? "",
      });
    }
    platform = await token("Platform", all);
    impostor = await token("Impostor", all);

    await signUp("ada@acme.example");
    await signUp("eu@eu.acme.example");
    await signUp("bo@elsewhere.example");
    await h.sql("update users set role = 'admin' where email = 'eu@eu.acme.example'");
  });

  it("answers nobody until an admin chooses the platform's client", async () => {
    const before = await call("POST", "", platform, { id: acme, name: "Acme" });
    expect(before).toMatchObject({ status: 403, body: { error: "not_the_platform" } });
    const { rows } = await h.sql("select id from users where email = $1", [adminEmail]);
    await setPlatformClient(h.database, {
      clientId: credentials.get("Platform")?.clientId ?? "",
      updatedBy: (rows[0] as { id: string }).id,
    });
    // As the Organizations screen does after a change; other replicas within 30 seconds.
    h.platformClient.clear();
  });

  it("is for the platform's client only, whatever scopes another holds", async () => {
    const refused = await call("POST", "", impostor, { id: acme, name: "Acme" });
    expect(refused).toMatchObject({ status: 403, body: { error: "not_the_platform" } });
    const partial = await token("Platform", ORGANIZATION_SCOPES.manage);
    expect((await call("GET", `/${acme}/accounts`, partial)).status).toBe(403);
  });

  it("creates the platform's organizations under its ids, with their domains", async () => {
    const made = await call(
      "POST",
      "",
      platform,
      { id: acme, name: "Acme", domains: ["Acme.example"] },
      "platform-user-7",
    );
    expect(made.status).toBe(201);
    expect(made.body.organization).toMatchObject({
      id: acme,
      name: "Acme",
      domains: [
        {
          domain: "acme.example",
          verified: false,
          record: organizationDomainRecord(h.env.betterAuthSecret, acme, "acme.example"),
        },
      ],
    });
    expect(await call("POST", "", platform, { id: acme, name: "Again" })).toMatchObject({
      status: 409,
      body: { error: "exists" },
    });
    expect(
      await call("POST", "", platform, { id: globex, name: "Globex", domains: ["acme.example"] }),
    ).toMatchObject({ status: 409, body: { error: "domain_taken" } });
    expect(
      await call("POST", "", platform, { id: globex, name: "Globex", domains: ["gmail.com"] }),
    ).toMatchObject({ status: 400, body: { error: "invalid_request" } });
    expect(
      (
        await call("POST", "", platform, {
          id: globex,
          name: "Globex",
          domains: ["globex.example"],
        })
      ).status,
    ).toBe(201);
    const { rows } = await h.sql(
      "select action, actor_client_id, acting_user, detail from organization_actions where organization_id = $1",
      [acme],
    );
    expect(rows).toEqual([
      {
        action: "organization.create",
        actor_client_id: credentials.get("Platform")?.clientId,
        acting_user: "platform-user-7",
        detail: "acme.example",
      },
    ]);
  });

  it("checks its domains' records and renames it", async () => {
    const record = organizationDomainRecord(h.env.betterAuthSecret, acme, "acme.example");
    expect(await call("POST", `/${acme}/verify-domains`, platform)).toMatchObject({
      status: 200,
      body: { missing: ["acme.example"] },
    });
    txt.set(record.name, [[record.value]]);
    const verified = await call("POST", `/${acme}/verify-domains`, platform);
    expect(verified.body).toMatchObject({
      missing: [],
      organization: { domains: [{ domain: "acme.example", verified: true }] },
    });
    expect(
      (await call("POST", `/${acme}/rename`, platform, { name: "Acme Inc." })).body.organization
        .name,
    ).toBe("Acme Inc.");
  });

  it("decides whether its managed accounts must use its single sign-on", async () => {
    expect((await call("GET", `/${acme}`, platform)).body.organization.requireSso).toBe(false);
    const on = await call("POST", `/${acme}/settings`, platform, { requireSso: true }, "ops-3");
    expect(on).toMatchObject({ status: 200, body: { organization: { requireSso: true } } });
    // Asked again, nothing changes and nothing more is recorded; a setting left out stays.
    await call("POST", `/${acme}/settings`, platform, { requireSso: true });
    expect(
      (await call("POST", `/${acme}/settings`, platform, {})).body.organization.requireSso,
    ).toBe(true);
    expect(await call("POST", `/${acme}/settings`, platform, { requireSso: "yes" })).toMatchObject({
      status: 400,
      body: { error: "invalid_request" },
    });
    const { rows } = await h.sql(
      "select detail, acting_user from organization_actions where organization_id = $1 and action = 'organization.require_sso'",
      [acme],
    );
    expect(rows).toEqual([{ detail: "on", acting_user: "ops-3" }]);
    await call("POST", `/${acme}/settings`, platform, { requireSso: false });
  });

  it("decides whether its managed accounts must have two-factor", async () => {
    expect((await call("GET", `/${acme}`, platform)).body.organization.requireTwoFactor).toBe(
      false,
    );
    const sessionsOf = async (email: string) =>
      (await h.sql("select count(*)::int as n from sessions where user_id = $1", [id(email)]))
        .rows[0];
    expect(await sessionsOf("ada@acme.example")).not.toEqual({ n: 0 });
    const kept = [await sessionsOf("eu@eu.acme.example"), await sessionsOf("bo@elsewhere.example")];
    const on = await call(
      "POST",
      `/${acme}/settings`,
      platform,
      { requireTwoFactor: true },
      "ops-4",
    );
    expect(on.body.organization).toMatchObject({ requireTwoFactor: true, requireSso: false });
    const { rows } = await h.sql(
      "select detail, acting_user from organization_actions where organization_id = $1 and action = 'organization.require_two_factor'",
      [acme],
    );
    expect(rows).toEqual([{ detail: "on", acting_user: "ops-4" }]);
    // Ada has no two-factor, so her password session ends; an admin's and a guest's stay.
    expect(await sessionsOf("ada@acme.example")).toEqual({ n: 0 });
    expect([
      await sessionsOf("eu@eu.acme.example"),
      await sessionsOf("bo@elsewhere.example"),
    ]).toEqual(kept);
    await call("POST", `/${acme}/settings`, platform, { requireTwoFactor: false });
  });

  it("gives a single-use setup link for its organization's admin", async () => {
    const made = await call("POST", `/${acme}/setup-link`, platform, undefined, "ops-3");
    expect(made.status).toBe(201);
    const { url, expiresAt } = made.body as unknown as { url: string; expiresAt: string };
    const link = new URL(url);
    expect(`${link.origin}${link.pathname}`).toBe(`${BASE_URL}/setup`);
    expect(link.searchParams.get("token")).toMatch(/^nsl_[A-Za-z0-9_-]{43}$/);
    const hours = (Date.parse(expiresAt) - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(23.9);
    expect(hours).toBeLessThanOrEqual(24);
    // Only its hash is kept.
    const { rows } = await h.sql(
      "select token_hash, acting_user from organization_setup_links where organization_id = $1",
      [acme],
    );
    expect(rows).toEqual([
      { token_hash: expect.stringMatching(/^[0-9a-f]{64}$/), acting_user: "ops-3" },
    ]);
    expect((await call("POST", `/${randomUUID()}/setup-link`, platform)).status).toBe(404);

    // Ended, the link and any session it started are no use.
    expect((await call("POST", `/${acme}/setup-link/end`, platform)).body).toEqual({ ended: 1 });
    const { rows: live } = await h.sql(
      "select count(*)::int as n from organization_setup_links where organization_id = $1 and expires_at > now()",
      [acme],
    );
    expect(live).toEqual([{ n: 0 }]);
  });

  it("sees only its own organizations", async () => {
    await h.sql("insert into organizations (id, name) values ($1, 'Made here')", [
      "00000000-0000-4000-8000-000000000001",
    ]);
    expect((await call("GET", "/00000000-0000-4000-8000-000000000001", platform)).status).toBe(404);
    expect((await call("GET", `/${randomUUID()}`, platform)).status).toBe(404);
  });

  it("lists and finds the accounts it manages, and no one else", async () => {
    const list = await call("GET", `/${acme}/accounts`, platform);
    // Never an admin's, though eu@eu.acme.example is at its domain.
    expect(list.body.accounts.map((a: { email: string }) => a.email)).toEqual(["ada@acme.example"]);
    expect(list.body).toMatchObject({ page: 1, pageCount: 1, total: 1 });
    expect(
      (await call("GET", `/${acme}/accounts/lookup?email=eu%40eu.acme.example`, platform)).status,
    ).toBe(404);
    expect(
      (await call("GET", `/${acme}/accounts/lookup?email=ADA%40acme.example`, platform)).body
        .account,
    ).toMatchObject({ id: id("ada@acme.example"), status: "active" });
    // A guest, or someone of another organization, is as good as nobody.
    expect(
      (await call("GET", `/${acme}/accounts/lookup?id=${id("bo@elsewhere.example")}`, platform))
        .status,
    ).toBe(404);
    expect((await call("GET", `/${globex}/accounts`, platform)).body.total).toBe(0);
  });

  it("signs a managed account out, disables and enables it at once, and records who asked", async () => {
    const ada = id("ada@acme.example");
    const signedOut = await call(
      "POST",
      `/${acme}/accounts/sign-out`,
      platform,
      { userId: ada },
      "platform-user-7",
    );
    expect(signedOut.status).toBe(200);
    expect(
      (await h.sql("select count(*)::int as n from sessions where user_id = $1", [ada])).rows,
    ).toEqual([{ n: 0 }]);

    const disabled = await call("POST", `/${acme}/accounts/disable`, platform, {
      userId: ada,
      reason: "Left the company",
    });
    expect(disabled.body.account).toMatchObject({ status: "disabled", disabledUntil: null });
    expect(h.emails.at(-1)?.to).toBe("ada@acme.example");
    expect(
      await call("POST", `/${acme}/accounts/disable`, platform, {
        userId: ada,
        until: new Date(Date.now() - 1000).toISOString(),
      }),
    ).toMatchObject({ status: 400 });

    expect(
      (await call("POST", `/${acme}/accounts/enable`, platform, { userId: ada })).body.account,
    ).toMatchObject({ status: "active" });
    expect(await call("POST", `/${acme}/accounts/enable`, platform, { userId: ada })).toMatchObject(
      { status: 409, body: { error: "not_disabled" } },
    );

    const { rows } = await h.sql(
      "select action, organization_id, acting_user from admin_actions where target_user_id = $1 order by created_at",
      [ada],
    );
    expect(rows).toEqual([
      { action: "user.sign_out", organization_id: acme, acting_user: "platform-user-7" },
      { action: "user.disable", organization_id: acme, acting_user: null },
      { action: "user.enable", organization_id: acme, acting_user: null },
    ]);
  });

  it("tells webhooks what the platform did to an account, and for which organization", async () => {
    const { deliveries } = await h.webhookReceiver();
    const ada = id("ada@acme.example");
    await call("POST", `/${acme}/accounts/sign-out`, platform, { userId: ada }, "platform-user-7");

    expect((await deliveries()).map((row) => [row.event_type, row.payload])).toEqual([
      [
        "user.signed_out_everywhere",
        expect.objectContaining({
          user_id: ada,
          initiating_entity: "admin",
          actor_client_id: credentials.get("Platform")?.clientId,
          organization_id: acme,
        }),
      ],
    ]);
    expect(JSON.stringify(await deliveries())).not.toContain("platform-user-7");
  });

  it("resets two-factor and removes passkeys of a managed account, and tells them", async () => {
    const ada = id("ada@acme.example");
    await h.sql(
      "insert into passkeys (user_id, credential_id, public_key, counter, device_type, backed_up) values ($1, 'ada-key', 'k', 0, 'multiDevice', true)",
      [ada],
    );
    await h.sql(
      "insert into sessions (token, user_id, expires_at, auth_methods) values ('ada-phone', $1, now() + interval '1 day', 'pop mfa')",
      [ada],
    );
    const reset = await call("POST", `/${acme}/accounts/reset-two-factor`, platform, {
      userId: ada,
    });
    expect(reset.status).toBe(200);
    expect(
      (await h.sql("select count(*)::int as n from sessions where user_id = $1", [ada])).rows,
    ).toEqual([{ n: 0 }]);
    expect(
      (await h.sql("select count(*)::int as n from passkeys where user_id = $1", [ada])).rows,
    ).toEqual([{ n: 0 }]);
    await h.settled();
    expect(h.emails.at(-1)?.to).toBe("ada@acme.example");
    expect(h.emails.at(-1)?.text).toContain("Your passkeys were removed too.");
  });

  it("can't lift a disable it didn't make, touch an admin, or a guest", async () => {
    const ada = id("ada@acme.example");
    await h.sql("update users set banned = true where id = $1", [ada]);
    await h.sql(
      "insert into admin_actions (action, target_user_id, actor_user_id) select 'user.disable', $1, id from users where email = $2",
      [ada, adminEmail],
    );
    expect(await call("POST", `/${acme}/accounts/enable`, platform, { userId: ada })).toMatchObject(
      { status: 409, body: { error: "disabled_elsewhere" } },
    );
    // Nor shorten it, or make it its own to lift.
    expect(
      await call("POST", `/${acme}/accounts/disable`, platform, {
        userId: ada,
        until: new Date(Date.now() + 60_000).toISOString(),
      }),
    ).toMatchObject({ status: 409, body: { error: "disabled_elsewhere" } });
    // Its own directory's disable is the directory's to lift, though it's the same organization.
    await h.sql(
      "insert into admin_actions (action, target_user_id, organization_id, by_directory) values ('user.disable', $1, $2, true)",
      [ada, acme],
    );
    await h.sql("update users set directory_off = true where id = $1", [ada]);
    expect(await call("POST", `/${acme}/accounts/enable`, platform, { userId: ada })).toMatchObject(
      { status: 409, body: { error: "disabled_elsewhere" } },
    );
    // Turned on again, the admin's disable is back in force.
    await h.sql("update users set directory_off = false where id = $1", [ada]);
    expect(await call("POST", `/${acme}/accounts/enable`, platform, { userId: ada })).toMatchObject(
      { status: 409, body: { error: "disabled_elsewhere" } },
    );
    // Nor one of its own while the company's directory has the account off.
    await h.sql(
      "insert into admin_actions (action, target_user_id, organization_id, actor_client_id) values ('user.disable', $1, $2, 'platform')",
      [ada, acme],
    );
    const until = new Date(Date.now() + 24 * 60 * 60 * 1000);
    await h.sql("update users set directory_off = true, ban_expires = null where id = $1", [ada]);
    await h.sql(
      "insert into admin_actions (action, target_user_id, organization_id, by_directory, detail) values ('user.disable', $1, $2, true, $3)",
      [ada, acme, until.toISOString()],
    );
    expect(await call("POST", `/${acme}/accounts/enable`, platform, { userId: ada })).toMatchObject(
      { status: 409, body: { error: "disabled_elsewhere" } },
    );
    // Once the directory turns it on again, the timed disable it put back is the platform's.
    await h.sql("update users set directory_off = false, ban_expires = $2 where id = $1", [
      ada,
      until,
    ]);
    expect((await call("POST", `/${acme}/accounts/enable`, platform, { userId: ada })).status).toBe(
      200,
    );

    // A directory's disable whose hold was cleared (its organization lost the domain) isn't the
    // platform's to lift, whatever the platform once disabled and lifted.
    await h.sql("update users set banned = true, ban_expires = null where id = $1", [ada]);
    await h.sql(
      "insert into admin_actions (action, target_user_id, organization_id, by_directory) values ('user.disable', $1, $2, true)",
      [ada, acme],
    );
    expect(await call("POST", `/${acme}/accounts/enable`, platform, { userId: ada })).toMatchObject(
      { status: 409, body: { error: "disabled_elsewhere" } },
    );
    await h.sql("update users set banned = false where id = $1", [ada]);

    expect(
      await call("POST", `/${acme}/accounts/disable`, platform, {
        userId: id("eu@eu.acme.example"),
      }),
    ).toMatchObject({ status: 403, body: { error: "admin_account" } });
    expect(
      (
        await call("POST", `/${acme}/accounts/disable`, platform, {
          userId: id("bo@elsewhere.example"),
        })
      ).status,
    ).toBe(404);
  });

  it("stops managing an account when the domain goes, and deletes the organization", async () => {
    expect(
      (await call("POST", `/${acme}/domains`, platform, { domains: ["acme.dev"] })).body
        .organization.domains,
    ).toMatchObject([{ domain: "acme.dev", verified: false }]);
    expect((await call("GET", `/${acme}/accounts`, platform)).body.total).toBe(0);
    expect((await call("POST", `/${acme}/delete`, platform)).body).toEqual({ deleted: true });
    expect((await call("GET", `/${acme}`, platform)).status).toBe(404);
    const { rows } = await h.sql(
      "select action from organization_actions where organization_id = $1 order by created_at",
      [acme],
    );
    expect((rows as { action: string }[]).map((row) => row.action)).toEqual([
      "organization.create",
      "organization.domains_verified",
      "organization.rename",
      "organization.require_sso",
      "organization.require_sso",
      "organization.require_two_factor",
      "organization.require_two_factor",
      "organization.setup_link",
      "organization.setup_links_end",
      "organization.domains",
      "organization.delete",
    ]);
    // A deleted organization's id isn't given out again: an old DNS record would prove it.
    expect(
      await call("POST", "", platform, { id: acme, name: "Acme", domains: ["acme.example"] }),
    ).toMatchObject({ status: 409, body: { error: "exists" } });
  });

  it("can't be asked for by a person's sign-in", async () => {
    const response = await request(
      "GET",
      `/api/auth/oauth2/authorize?${new URLSearchParams({
        response_type: "code",
        client_id: credentials.get("Platform")?.clientId ?? "",
        scope: `openid ${ORGANIZATION_SCOPES.accounts}`,
      })}`,
      {},
    );
    const location = response.headers.get("location") ?? "";
    expect(response.status === 400 || location.includes("error=")).toBe(true);
  });

  it("has no directory sync endpoints without SCIM", async () => {
    // Not there at all: an unknown route, not the API's own not_found.
    for (const [method, path] of [
      ["GET", `/${globex}/scim`],
      ["POST", `/${globex}/scim/token`],
    ] as const) {
      const response = await call(method, path, platform);
      expect(response.status).toBe(404);
      expect(response.body.error).toBeUndefined();
    }
  });
});
