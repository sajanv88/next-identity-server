// Directory sync through the real createAuth() configuration: an organization's identity
// provider, played by fetch, provisions its managed accounts over SCIM 2.0 with its own token.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { removeOrganizationDomain } from "@repo/db";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { oidcClientDefaults } from "./oidc-client-defaults";
import { APP_ORIGIN, BASE_URL, createHarness } from "./test-harness";

type Harness = Awaited<ReturnType<typeof createHarness>>;
type ScimBody = {
  id: string;
  userName: string;
  totalResults: number;
  status: string;
  detail: string;
};

const USER_SCHEMA = "urn:ietf:params:scim:schemas:core:2.0:User";
const PATCH_SCHEMA = "urn:ietf:params:scim:api:messages:2.0:PatchOp";
const LOGOUT_URI = "https://app.localtest.me/api/auth/backchannel-logout";
const password = "correct horse battery staple";
const adminEmail = "ops@localtest.me";

describe("directory sync (SCIM)", () => {
  const realFetch = globalThis.fetch;
  let h: Harness;
  let nextIp = 1;
  let delivered: string[] = [];
  const acme = randomUUID();
  const globex = randomUUID();
  const tokens = new Map<string, string>();

  beforeEach(() => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url === LOGOUT_URI) {
        delivered.push(new URLSearchParams(String(init?.body ?? "")).get("logout_token") ?? "");
        return new Response(null, { status: 200 });
      }
      return realFetch(input, init);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function scim(organization: string, method: string, path: string, body?: unknown) {
    const response = await h.auth.handler(
      new Request(`${BASE_URL}/api/auth/scim/v2${path}`, {
        method,
        headers: {
          authorization: `Bearer ${tokens.get(organization)}`,
          "content-type": "application/scim+json",
          "x-forwarded-for": `192.0.2.${nextIp++}, 10.0.0.2`,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
    await h.settled();
    const text = await response.text();
    return { status: response.status, body: (text ? JSON.parse(text) : {}) as ScimBody };
  }

  function newUser(email: string, extra: Record<string, unknown> = {}) {
    return {
      schemas: [USER_SCHEMA],
      userName: email,
      name: { givenName: email.split("@")[0], familyName: "Directory" },
      emails: [{ value: email, primary: true, type: "work" }],
      active: true,
      ...extra,
    };
  }

  const deactivate = {
    schemas: [PATCH_SCHEMA],
    Operations: [{ op: "replace", value: { active: false } }],
  };
  // Entra ID's own shape: a capitalised op, a path, and the value as a string.
  const entraReactivate = {
    schemas: [PATCH_SCHEMA],
    Operations: [{ op: "Replace", path: "active", value: "True" }],
  };

  async function userRow(email: string) {
    const { rows } = await h.sql(
      "select id, name, email_verified, banned, ban_reason from users where email = $1",
      [email],
    );
    return rows[0] as
      | { id: string; name: string; email_verified: boolean; banned: boolean | null }
      | undefined;
  }

  async function records(userId: string) {
    const { rows } = await h.sql(
      "select action, organization_id, by_directory, actor_user_id from admin_actions where target_user_id = $1 order by created_at",
      [userId],
    );
    return rows as { action: string; organization_id: string; by_directory: boolean }[];
  }

  async function signUp(email: string) {
    const browser = h.browser(`203.0.113.${nextIp++}`);
    await browser.request("POST", "/api/auth/sign-up/email", {
      json: { email, password, name: "Self" },
    });
    await h.sql("update users set email_verified = true where email = $1", [email]);
    return browser;
  }

  async function signIn(email: string) {
    const browser = h.browser(`203.0.113.${nextIp++}`);
    const response = await browser.request("POST", "/api/auth/sign-in/email", {
      json: { email, password },
    });
    return { browser, response };
  }

  beforeAll(async () => {
    h = await createHarness({ scim: { tokenSecret: "scim-token-secret-0123456789abcdefghij" } });
    await h.sql("insert into organizations (id, name) values ($1, 'Acme'), ($2, 'Globex')", [
      acme,
      globex,
    ]);
    await h.sql(
      `insert into organization_domains (organization_id, domain, verified_at) values
        ($1, 'acme.example', now()), ($1, 'acme-labs.example', null),
        ($2, 'globex.example', now())`,
      [acme, globex],
    );
    for (const organization of [acme, globex]) {
      const made = await h.auth.api.createSCIMManagedConnection({
        body: {
          creationRequestId: randomUUID(),
          provisioningDomainId: organization,
          actorId: "test",
          scopes: ["scim.users.read", "scim.users.write", "scim.groups.read", "scim.groups.write"],
          expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        },
      });
      tokens.set(organization, made.token);
    }
    await signUp(adminEmail);
    await h.sql("update users set role = 'admin' where email = $1", [adminEmail]);
  });

  it("creates an account at a verified domain, confirmed and without a password", async () => {
    const created = await scim(acme, "POST", "/Users", newUser("ada@acme.example"));
    expect(created.status).toBe(201);
    const user = await userRow("ada@acme.example");
    expect(user).toMatchObject({ email_verified: true, banned: false });
    const { rows } = await h.sql("select provider_id from accounts where user_id = $1", [user?.id]);
    expect(rows).toEqual([]);
  });

  it("refuses an email outside the organization's verified domains", async () => {
    for (const [organization, email] of [
      [acme, "bo@elsewhere.example"],
      [acme, "pat@acme-labs.example"],
      [acme, "gil@globex.example"],
      [globex, "eve@acme.example"],
    ] as const) {
      const refused = await scim(organization, "POST", "/Users", newUser(email));
      expect(refused).toMatchObject({ status: 403, body: { status: "403" } });
      expect(await userRow(email)).toBeUndefined();
    }
  });

  it("links an account that signed up at the domain, keeping its password", async () => {
    await signUp("cy@acme.example");
    const before = await userRow("cy@acme.example");
    const linked = await scim(acme, "POST", "/Users", newUser("cy@acme.example"));
    expect(linked.status).toBe(201);
    const after = await userRow("cy@acme.example");
    expect(after).toMatchObject({ id: before?.id, name: "cy Directory" });
    expect((await signIn("cy@acme.example")).response.status).toBe(200);
  });

  it("never touches an admin's account", async () => {
    await signUp("root@acme.example");
    await h.sql("update users set role = 'admin' where email = 'root@acme.example'");
    const refused = await scim(acme, "POST", "/Users", newUser("root@acme.example"));
    expect(refused.status).toBe(403);

    const dee = await scim(acme, "POST", "/Users", newUser("dee@acme.example"));
    await h.sql("update users set role = 'admin' where email = 'dee@acme.example'");
    expect((await scim(acme, "PATCH", `/Users/${dee.body.id}`, deactivate)).status).toBe(403);
    expect(await userRow("dee@acme.example")).toMatchObject({ banned: false });
  });

  it("deactivating disables the account, signs it out of its apps, and tells the person", async () => {
    const admin = (await signIn(adminEmail)).browser;
    const client = await h.auth.api.adminCreateOAuthClient({
      body: {
        ...oidcClientDefaults([]),
        client_name: "Zone",
        redirect_uris: [`${APP_ORIGIN}/zone/callback`],
        token_endpoint_auth_method: "client_secret_basic",
        skip_consent: true,
        backchannel_logout_uri: LOGOUT_URI,
      },
      headers: new Headers({
        cookie: [...admin.jar].map(([name, value]) => `${name}=${value}`).join("; "),
      }),
    });
    const { browser } = await signIn("cy@acme.example");
    const verifier = randomBytes(32).toString("base64url");
    const authorize = await browser.request(
      "GET",
      `/api/auth/oauth2/authorize?${new URLSearchParams({
        response_type: "code",
        client_id: client.client_id,
        redirect_uri: `${APP_ORIGIN}/zone/callback`,
        scope: "openid offline_access",
        state: "s",
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
        code_challenge_method: "S256",
      })}`,
    );
    const code = new URL(authorize.headers.get("location") ?? "").searchParams.get("code") ?? "";
    const tokenResponse = await browser.request("POST", "/api/auth/oauth2/token", {
      form: {
        grant_type: "authorization_code",
        code,
        redirect_uri: `${APP_ORIGIN}/zone/callback`,
        code_verifier: verifier,
      },
      headers: {
        authorization: `Basic ${Buffer.from(`${client.client_id}:${client.client_secret}`).toString("base64")}`,
      },
    });
    expect((await tokenResponse.json()).refresh_token).toEqual(expect.any(String));
    const user = await userRow("cy@acme.example");
    const { body } = await scim(
      acme,
      "GET",
      `/Users?filter=${encodeURIComponent('userName eq "cy@acme.example"')}`,
    );
    const scimId = (body as unknown as { Resources: { id: string }[] }).Resources[0]?.id;

    delivered = [];
    expect((await scim(acme, "PATCH", `/Users/${scimId}`, deactivate)).status).toBe(200);

    expect(await userRow("cy@acme.example")).toMatchObject({ banned: true });
    const sessions = await h.sql("select id from sessions where user_id = $1", [user?.id]);
    expect(sessions.rows).toEqual([]);
    const live = await h.sql(
      "select id from oauth_refresh_tokens where user_id = $1 and revoked is null",
      [user?.id],
    );
    expect(live.rows).toEqual([]);
    await vi.waitFor(() => expect(delivered).toHaveLength(1));
    expect(await records(user?.id ?? "")).toEqual([
      expect.objectContaining({
        action: "user.disable",
        organization_id: acme,
        by_directory: true,
      }),
    ]);
    const email = h.emails.at(-1);
    expect(email).toMatchObject({
      to: "cy@acme.example",
      subject: expect.stringContaining("Your account has been disabled"),
    });
    expect(email?.text).toContain("Your company's directory turned off");
    const refused = await signIn("cy@acme.example");
    expect(refused.response.status).toBe(403);

    expect((await scim(acme, "PATCH", `/Users/${scimId}`, entraReactivate)).status).toBe(200);
    expect(await userRow("cy@acme.example")).toMatchObject({ banned: false });
    expect((await records(user?.id ?? "")).map((row) => row.action)).toEqual([
      "user.disable",
      "user.enable",
    ]);
    expect(h.emails.at(-1)?.text).toContain("Your company's directory turned your");
    expect((await signIn("cy@acme.example")).response.status).toBe(200);
  });

  it("remembers the directory has someone off, even under another's disable", async () => {
    const max = await scim(acme, "POST", "/Users", newUser("max@acme.example"));
    const user = await userRow("max@acme.example");
    await h.sql("update users set banned = true where id = $1", [user?.id]);
    await h.sql(
      "insert into admin_actions (action, target_user_id, organization_id, actor_client_id) values ('user.disable', $1, $2, 'platform')",
      [user?.id, acme],
    );
    const off = async () =>
      (await h.sql("select directory_off, directory_off_by from users where id = $1", [user?.id]))
        .rows[0];
    expect((await scim(acme, "PATCH", `/Users/${max.body.id}`, deactivate)).status).toBe(200);
    expect(await off()).toEqual({ directory_off: true, directory_off_by: acme });
    expect((await scim(acme, "PATCH", `/Users/${max.body.id}`, entraReactivate)).status).toBe(200);
    expect(await off()).toEqual({ directory_off: false, directory_off_by: null });
    // A DELETE without an externalId leaves no tombstone, and still counts, as Acme's.
    expect((await scim(acme, "DELETE", `/Users/${max.body.id}`)).status).toBe(204);
    expect(await off()).toEqual({ directory_off: true, directory_off_by: acme });
    expect(await userRow("max@acme.example")).toMatchObject({ banned: true });
  });

  it("leaves a disable it didn't make where it is", async () => {
    const ed = await scim(acme, "POST", "/Users", newUser("ed@acme.example"));
    const user = await userRow("ed@acme.example");
    const { rows } = await h.sql("select id from users where email = $1", [adminEmail]);
    await h.sql("update users set banned = true, ban_reason = 'Lost laptop' where id = $1", [
      user?.id,
    ]);
    await h.sql(
      "insert into admin_actions (action, target_user_id, actor_user_id) values ('user.disable', $1, $2)",
      [user?.id, (rows[0] as { id: string }).id],
    );

    expect((await scim(acme, "PATCH", `/Users/${ed.body.id}`, deactivate)).status).toBe(200);
    expect((await scim(acme, "PATCH", `/Users/${ed.body.id}`, entraReactivate)).status).toBe(200);
    expect(await userRow("ed@acme.example")).toMatchObject({ banned: true });
    expect((await records(user?.id ?? "")).filter((row) => row.by_directory)).toEqual([]);
  });

  it("replaces an account nobody confirmed, rather than handing it over", async () => {
    const squatter = h.browser(`203.0.113.${nextIp++}`);
    await squatter.request("POST", "/api/auth/sign-up/email", {
      json: { email: "hal@acme.example", password, name: "Squatter" },
    });
    const before = await userRow("hal@acme.example");
    expect(before).toMatchObject({ email_verified: false });

    expect((await scim(acme, "POST", "/Users", newUser("hal@acme.example"))).status).toBe(201);
    const after = await userRow("hal@acme.example");
    expect(after?.id).not.toBe(before?.id);
    expect(after).toMatchObject({ email_verified: true, name: "hal Directory" });
    expect((await signIn("hal@acme.example")).response.status).not.toBe(200);
    expect(await records(before?.id ?? "")).toEqual([
      expect.objectContaining({ action: "user.delete", organization_id: acme, by_directory: true }),
    ]);
  });

  it("keeps someone's timed disable from lapsing while the directory has the account off", async () => {
    const { deliveries } = await h.webhookReceiver({ events: ["user.disabled"] });
    const ivy = await scim(acme, "POST", "/Users", newUser("ivy@acme.example"));
    const user = await userRow("ivy@acme.example");
    const until = new Date(Date.now() + 24 * 60 * 60 * 1000);
    await h.sql("update users set banned = true, ban_expires = $2 where id = $1", [
      user?.id,
      until,
    ]);
    await h.sql(
      "insert into admin_actions (action, target_user_id, actor_user_id, detail) select 'user.disable', $1, id, $2 from users where email = $3",
      [user?.id, until.toISOString(), adminEmail],
    );
    const ends = async () =>
      (await h.sql("select banned, ban_expires from users where id = $1", [user?.id])).rows[0];

    expect((await scim(acme, "PATCH", `/Users/${ivy.body.id}`, deactivate)).status).toBe(200);
    expect(await ends()).toEqual({ banned: true, ban_expires: null });

    expect((await scim(acme, "PATCH", `/Users/${ivy.body.id}`, entraReactivate)).status).toBe(200);
    expect(await ends()).toEqual({ banned: true, ban_expires: until });

    await h.settled();
    expect((await deliveries()).map((row) => row.payload.until)).toEqual([
      undefined,
      until.toISOString(),
    ]);
  });

  it("takes a new email only at the organization's verified domains", async () => {
    const fay = await scim(acme, "POST", "/Users", newUser("fay@acme.example"));
    const moved = await scim(acme, "PUT", `/Users/${fay.body.id}`, newUser("fay@eu.acme.example"));
    expect(moved.status).toBe(200);
    expect(await userRow("fay@eu.acme.example")).toMatchObject({ email_verified: true });

    const away = await scim(acme, "PUT", `/Users/${fay.body.id}`, newUser("fay@elsewhere.example"));
    expect(away.status).toBe(403);
    expect(await userRow("fay@elsewhere.example")).toBeUndefined();
    expect(await userRow("fay@eu.acme.example")).toBeDefined();
  });

  it("reaches only its own organization's resources", async () => {
    const ada = await scim(
      acme,
      "GET",
      `/Users?filter=${encodeURIComponent('userName eq "ada@acme.example"')}`,
    );
    expect(ada.body.totalResults).toBe(1);
    const fromGlobex = await scim(
      globex,
      "GET",
      `/Users?filter=${encodeURIComponent('userName eq "ada@acme.example"')}`,
    );
    expect(fromGlobex.body.totalResults).toBe(0);
    const id = (ada.body as unknown as { Resources: { id: string }[] }).Resources[0]?.id;
    expect((await scim(globex, "GET", `/Users/${id}`)).status).toBe(404);
    expect((await scim(globex, "PATCH", `/Users/${id}`, deactivate)).status).toBe(404);
  });

  it("disables an account the directory deletes, and keeps it", async () => {
    const gus = await scim(acme, "POST", "/Users", newUser("gus@acme.example"));
    const user = await userRow("gus@acme.example");
    expect((await scim(acme, "DELETE", `/Users/${gus.body.id}`)).status).toBe(204);
    expect(await userRow("gus@acme.example")).toMatchObject({ id: user?.id, banned: true });
    expect(await records(user?.id ?? "")).toEqual([
      expect.objectContaining({ action: "user.disable", by_directory: true }),
    ]);
  });

  it("never disables an admin's account when the directory deletes it", async () => {
    const jo = await scim(acme, "POST", "/Users", newUser("jo@acme.example"));
    await h.sql("update users set role = 'admin' where email = 'jo@acme.example'");
    expect((await scim(acme, "DELETE", `/Users/${jo.body.id}`)).status).toBe(403);
    expect(await userRow("jo@acme.example")).toMatchObject({ banned: false });
  });

  it("lets go of its accounts once the organization loses their domain", async () => {
    await h.sql(
      "insert into organization_domains (organization_id, domain, verified_at) values ($1, 'acme.test', now())",
      [acme],
    );
    const kai = await scim(acme, "POST", "/Users", newUser("kai@acme.test"));
    const lou = await scim(
      acme,
      "POST",
      "/Users",
      newUser("lou@acme.test", { externalId: "lou-1" }),
    );
    expect((await scim(acme, "DELETE", `/Users/${lou.body.id}`)).status).toBe(204);
    const kaiBefore = await userRow("kai@acme.test");
    const louBefore = await userRow("lou@acme.test");

    expect(await removeOrganizationDomain(h.database, acme, "acme.test")).toBe(true);

    // Neither a PUT nor a POST with the deleted user's externalId can move them to its domains.
    const moved = await scim(acme, "PUT", `/Users/${kai.body.id}`, newUser("kai@acme.example"));
    expect(moved.status).toBe(404);
    const again = await scim(
      acme,
      "POST",
      "/Users",
      newUser("lou@acme.example", { externalId: "lou-1" }),
    );
    expect(again.status).toBe(201);
    expect(await userRow("kai@acme.test")).toMatchObject({ id: kaiBefore?.id, banned: false });
    expect(await userRow("lou@acme.test")).toMatchObject({ id: louBefore?.id });
    expect((await userRow("lou@acme.example"))?.id).not.toBe(louBefore?.id);
    expect(await userRow("kai@acme.example")).toBeUndefined();
    // Its say over the account it deleted went with the domain.
    const { rows } = await h.sql(
      "select directory_off, directory_off_by from users where id = $1",
      [louBefore?.id],
    );
    expect(rows).toEqual([{ directory_off: false, directory_off_by: null }]);
  });

  it("links an account to one organization's directory only", async () => {
    // Initech claims a subdomain of Acme's, so both manage the people there.
    const initech = randomUUID();
    await h.sql("insert into organizations (id, name) values ($1, 'Initech')", [initech]);
    await h.sql(
      "insert into organization_domains (organization_id, domain, verified_at) values ($1, 'eu.acme.example', now())",
      [initech],
    );
    const made = await h.auth.api.createSCIMManagedConnection({
      body: {
        creationRequestId: randomUUID(),
        provisioningDomainId: initech,
        actorId: "test",
        scopes: ["scim.users.read", "scim.users.write"],
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      },
    });
    tokens.set(initech, made.token);

    // Acme's directory deleted her and keeps its say: Initech's can't take her over.
    const nia = await scim(
      acme,
      "POST",
      "/Users",
      newUser("nia@eu.acme.example", { externalId: "nia-1" }),
    );
    expect((await scim(acme, "DELETE", `/Users/${nia.body.id}`)).status).toBe(204);
    const refused = await scim(
      initech,
      "POST",
      "/Users",
      newUser("nia@eu.acme.example", { userName: "nia.initech" }),
    );
    expect(refused).toMatchObject({ status: 403, body: { status: "403" } });
    expect(await userRow("nia@eu.acme.example")).toMatchObject({ banned: true });

    // Deleted without an externalId, no link or tombstone is left, but Acme's off still is.
    const oli = await scim(acme, "POST", "/Users", newUser("oli@eu.acme.example"));
    expect((await scim(acme, "DELETE", `/Users/${oli.body.id}`)).status).toBe(204);
    const again = await scim(
      initech,
      "POST",
      "/Users",
      newUser("oli@eu.acme.example", { userName: "oli.initech" }),
    );
    expect(again.status).toBe(403);
    const { rows } = await h.sql(
      "select banned, directory_off, directory_off_by from users where email = 'oli@eu.acme.example'",
    );
    expect(rows).toEqual([{ banned: true, directory_off: true, directory_off_by: acme }]);
  });

  it("tells webhooks of the accounts it creates, replaces, turns off and on", async () => {
    const { deliveries } = await h.webhookReceiver({ personal: true });
    const squatter = h.browser(`203.0.113.${nextIp++}`);
    await squatter.request("POST", "/api/auth/sign-up/email", {
      json: { email: "wes@acme.example", password, name: "Squatter" },
    });
    const replaced = await userRow("wes@acme.example");
    const wes = await scim(acme, "POST", "/Users", newUser("wes@acme.example"));
    const created = await userRow("wes@acme.example");
    await scim(acme, "PATCH", `/Users/${wes.body.id}`, deactivate);
    await scim(acme, "PATCH", `/Users/${wes.body.id}`, entraReactivate);

    const events = (await deliveries()).map((row) => [row.event_type, row.payload]);
    expect(events).toEqual([
      ["user.created", expect.objectContaining({ user_id: replaced?.id, via: "sign_up" })],
      [
        "user.deleted",
        expect.objectContaining({ user_id: replaced?.id, organization_id: acme, name: "Squatter" }),
      ],
      ["user.created", expect.objectContaining({ user_id: created?.id, via: "directory" })],
      [
        "user.disabled",
        expect.objectContaining({
          user_id: created?.id,
          by_directory: true,
          organization_id: acme,
        }),
      ],
      [
        "user.enabled",
        expect.objectContaining({
          user_id: created?.id,
          by_directory: true,
          organization_id: acme,
        }),
      ],
    ]);
  });

  it("tells webhooks what an update changed, and nothing when it changed nothing", async () => {
    const gus = await scim(acme, "POST", "/Users", newUser("gus@acme.example"));
    const { deliveries } = await h.webhookReceiver({ personal: true, events: ["user.updated"] });
    // Identity providers send the whole profile again on every update.
    await scim(acme, "PUT", `/Users/${gus.body.id}`, newUser("gus@acme.example"));
    await scim(acme, "PUT", `/Users/${gus.body.id}`, newUser("gus@eu.acme.example"));
    await scim(
      acme,
      "PUT",
      `/Users/${gus.body.id}`,
      newUser("gus@eu.acme.example", { name: { givenName: "Gustav", familyName: "Directory" } }),
    );
    const id = (await userRow("gus@eu.acme.example"))?.id;

    expect((await deliveries()).map((row) => row.payload)).toEqual([
      expect.objectContaining({
        user_id: id,
        changed: ["email"],
        email: "gus@eu.acme.example",
        by_directory: true,
        organization_id: acme,
      }),
      expect.objectContaining({ user_id: id, changed: ["name"], name: "Gustav Directory" }),
    ]);
  });

  it("refuses a token it didn't issue", async () => {
    tokens.set("forged", "scim_not-a-real-token");
    expect((await scim("forged", "GET", "/Users")).status).toBe(401);
  });
});
