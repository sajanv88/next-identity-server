// The management API through the real createAuth() configuration and the provisioning script:
// a service with its own token looks people up, signs them out, disables and enables them,
// and nothing else gets in.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { parseProvisionFile, provision } from "../../../scripts/provision-core";
import { MANAGEMENT_SCOPES, managementResource } from "../config/management";
import { APP_ORIGIN, BASE_URL, createHarness, linkIn, testOAuth } from "./test-harness";

type Harness = Awaited<ReturnType<typeof createHarness>>;
type Credentials = { clientId: string; secret: string };

const management = managementResource(BASE_URL);
const api = "https://api.localtest.me";
const oauth = testOAuth({
  resources: [api, management],
  apiScopes: ["crm", MANAGEMENT_SCOPES.read, MANAGEMENT_SCOPES.manage],
  managementResource: management,
});
const adminEmail = "ops@localtest.me";
const personEmail = "person@localtest.me";
const personPassword = "correct horse battery staple";
const redirectUri = `${APP_ORIGIN}/app/callback`;

const clients = [
  {
    type: "machine",
    name: "Operator console",
    scopes: [MANAGEMENT_SCOPES.read, MANAGEMENT_SCOPES.manage],
    resources: [management],
  },
  { type: "machine", name: "Reader", scopes: [MANAGEMENT_SCOPES.read], resources: [management] },
  { type: "machine", name: "CRM", scopes: ["crm"], resources: [api] },
  // An app people sign in to, allowed the read scope: a person's token still can't manage.
  {
    type: "web",
    name: "App",
    redirectUris: [redirectUri],
    firstParty: true,
    scopes: [MANAGEMENT_SCOPES.read],
    resources: [management],
  },
];

function basic({ clientId, secret }: Credentials) {
  return `Basic ${Buffer.from(`${clientId}:${secret}`).toString("base64")}`;
}

describe("management API", () => {
  let h: Harness;
  const credentials = new Map<string, Credentials>();
  let personId: string;
  let adminId: string;
  let nextIp = 1;

  function as(name: string): Credentials {
    const found = credentials.get(name);
    if (!found) throw new Error(`no client ${name}`);
    return found;
  }

  async function serviceToken(name: string, resource: string, scope: string) {
    const response = await h
      .browser(`198.51.100.${nextIp++}`)
      .request("POST", "/api/auth/oauth2/token", {
        form: { grant_type: "client_credentials", resource, scope },
        headers: { authorization: basic(as(name)) },
      });
    const body = (await response.json()) as { access_token?: string; error?: string };
    if (!body.access_token) throw new Error(`no token for ${name}: ${JSON.stringify(body)}`);
    return body.access_token;
  }

  async function call(
    method: "GET" | "POST",
    path: string,
    token: string | undefined,
    json?: Record<string, unknown>,
  ) {
    const response = await h
      .browser(`192.0.2.${nextIp++}`)
      .request(method, `/api/auth/management${path}`, {
        ...(json ? { json } : {}),
        headers: token ? { authorization: `Bearer ${token}` } : {},
      });
    const text = await response.text();
    return {
      status: response.status,
      challenge: response.headers.get("www-authenticate"),
      body: (text ? JSON.parse(text) : {}) as Record<string, unknown>,
    };
  }

  let operator: string;
  let reader: string;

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

    const person = h.browser("203.0.113.150");
    await person.request("POST", "/api/auth/sign-up/email", {
      json: { email: personEmail, password: personPassword, name: "Pat Person" },
    });
    await person.request("GET", linkIn(h.emails.at(-1)));
    const { rows } = await h.sql("select id, email from users order by email");
    for (const row of rows as { id: string; email: string }[]) {
      if (row.email === personEmail) personId = row.id;
      if (row.email === adminEmail) adminId = row.id;
    }

    operator = await serviceToken(
      "Operator console",
      management,
      `${MANAGEMENT_SCOPES.read} ${MANAGEMENT_SCOPES.manage}`,
    );
    reader = await serviceToken("Reader", management, MANAGEMENT_SCOPES.read);
  });

  it("finds a person by email or id, without anything secret", async () => {
    const byEmail = await call(
      "GET",
      `/users?email=${encodeURIComponent("Person@LocalTest.me")}`,
      reader,
    );
    expect(byEmail.status).toBe(200);
    expect(byEmail.body.user).toMatchObject({
      id: personId,
      email: personEmail,
      name: "Pat Person",
      emailVerified: true,
      status: "active",
      disabledUntil: null,
      twoFactorEnabled: false,
    });
    expect(Object.keys(byEmail.body.user as object).sort()).toEqual([
      "createdAt",
      "disabledUntil",
      "email",
      "emailVerified",
      "id",
      "lastActiveAt",
      "name",
      "status",
      "twoFactorEnabled",
    ]);
    const byId = await call("GET", `/users?id=${personId}`, reader);
    expect(byId.body.user).toMatchObject({ email: personEmail });
    expect((await call("GET", "/users?email=nobody%40localtest.me", reader)).status).toBe(404);
    expect((await call("GET", "/users?email=not-an-email", reader)).status).toBe(400);
  });

  it("refuses a call without a token, with another API's, or without the scope", async () => {
    const none = await call("GET", `/users?id=${personId}`, undefined);
    expect(none.status).toBe(401);
    expect(none.challenge).toContain('error="invalid_token"');

    const crm = await serviceToken("CRM", api, "crm");
    expect((await call("GET", `/users?id=${personId}`, crm)).status).toBe(401);
    expect((await call("GET", `/users?id=${personId}`, "not.a.token")).status).toBe(401);

    const readOnly = await call("POST", "/users/sign-out", reader, { userId: personId });
    expect(readOnly.status).toBe(403);
    expect(readOnly.challenge).toContain('error="insufficient_scope"');
    expect(readOnly.challenge).toContain(`scope="${MANAGEMENT_SCOPES.manage}"`);
  });

  it("refuses a person's token, even with the scope", async () => {
    const person = h.browser("203.0.113.151");
    await person.request("POST", "/api/auth/sign-in/email", {
      json: { email: personEmail, password: personPassword },
    });
    const app = as("App");
    const verifier = randomBytes(32).toString("base64url");
    const authorize = await person.request(
      "GET",
      `/api/auth/oauth2/authorize?${new URLSearchParams({
        response_type: "code",
        client_id: app.clientId,
        redirect_uri: redirectUri,
        scope: `openid ${MANAGEMENT_SCOPES.read}`,
        state: "s",
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
        code_challenge_method: "S256",
        resource: management,
      })}`,
    );
    const code = new URL(authorize.headers.get("location") ?? "").searchParams.get("code") ?? "";
    const exchanged = await person.request("POST", "/api/auth/oauth2/token", {
      form: {
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        code_verifier: verifier,
        resource: management,
      },
      headers: { authorization: basic(app) },
    });
    const token = String(((await exchanged.json()) as { access_token?: string }).access_token);
    const refused = await call("GET", `/users?id=${personId}`, token);
    expect(refused.status).toBe(403);
    expect(refused.challenge).toContain('error="insufficient_scope"');
  });

  it("leaves admin accounts alone", async () => {
    for (const path of ["/users/sign-out", "/users/disable", "/users/enable"]) {
      const refused = await call("POST", path, operator, { userId: adminId });
      expect(refused.status).toBe(403);
      expect(refused.body.error).toBe("admin_account");
    }
    // Reading one is fine: it's how a service tells why it can't act.
    expect((await call("GET", `/users?id=${adminId}`, reader)).status).toBe(200);
  });

  it("signs a person out everywhere, and logs it as the client's", async () => {
    const browser = h.browser("203.0.113.152");
    await browser.request("POST", "/api/auth/sign-in/email", {
      json: { email: personEmail, password: personPassword },
    });
    const before = await h.sql("select count(*)::int as n from sessions where user_id = $1", [
      personId,
    ]);
    expect((before.rows[0] as { n: number }).n).toBeGreaterThan(0);

    const done = await call("POST", "/users/sign-out", operator, { userId: personId });
    expect(done.status).toBe(200);
    const after = await h.sql("select count(*)::int as n from sessions where user_id = $1", [
      personId,
    ]);
    expect((after.rows[0] as { n: number }).n).toBe(0);
    const live = await h.sql(
      "select count(*)::int as n from oauth_refresh_tokens where user_id = $1 and revoked is null",
      [personId],
    );
    expect((live.rows[0] as { n: number }).n).toBe(0);

    const { rows } = await h.sql(
      "select action, actor_user_id, actor_client_id from admin_actions where target_user_id = $1 order by created_at desc limit 1",
      [personId],
    );
    expect(rows[0]).toEqual({
      action: "user.sign_out",
      actor_user_id: null,
      actor_client_id: as("Operator console").clientId,
    });
  });

  it("disables a person until a date, and enables them again, emailing them each time", async () => {
    const until = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
    const sent = h.emails.length;
    const disabled = await call("POST", "/users/disable", operator, {
      userId: personId,
      until: until.toISOString(),
      reason: "Unpaid invoices",
    });
    expect(disabled.status).toBe(200);
    const found = await call("GET", `/users?id=${personId}`, reader);
    expect(found.body.user).toMatchObject({
      status: "disabled",
      disabledUntil: until.toISOString(),
    });
    // The reason is for the admins: not in what the API shows.
    expect(JSON.stringify(found.body)).not.toContain("Unpaid");

    const signIn = await h.browser("203.0.113.153").request("POST", "/api/auth/sign-in/email", {
      json: { email: personEmail, password: personPassword },
    });
    expect(signIn.status).toBe(403);
    await h.settled();
    expect(h.emails.slice(sent).map((email) => email.to)).toEqual([personEmail]);

    expect((await call("POST", "/users/enable", operator, { userId: personId })).status).toBe(200);
    expect((await call("GET", `/users?id=${personId}`, reader)).body.user).toMatchObject({
      status: "active",
      disabledUntil: null,
    });
    await h.settled();
    expect(h.emails.slice(sent).map((email) => email.to)).toEqual([personEmail, personEmail]);

    const { rows } = await h.sql(
      "select action, detail from admin_actions where target_user_id = $1 and actor_client_id is not null order by created_at",
      [personId],
    );
    expect(rows).toEqual([
      { action: "user.sign_out", detail: null },
      { action: "user.disable", detail: until.toISOString() },
      { action: "user.enable", detail: null },
    ]);
  });

  it("refuses a disable that ends in the past or more than a year ahead", async () => {
    for (const until of [
      new Date(Date.now() - 60_000).toISOString(),
      new Date(Date.now() + 400 * 24 * 60 * 60 * 1000).toISOString(),
      "tomorrow",
    ]) {
      const refused = await call("POST", "/users/disable", operator, { userId: personId, until });
      expect(refused.status).toBe(400);
    }
    expect((await call("POST", "/users/disable", operator, { userId: randomUUID() })).status).toBe(
      404,
    );
  });
});
