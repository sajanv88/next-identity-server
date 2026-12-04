// The management API through the real createAuth() configuration and the provisioning script:
// a service with its own token looks people up at once, and files sign-outs, disables and
// enables, which wait for an admin (features/user-admin decides them). Nothing else gets in.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { parseProvisionFile, provision } from "../../../scripts/provision-core";
import { MANAGEMENT_SCOPES, managementResource } from "../config/management";
import { MAX_PENDING_PER_CLIENT, NOTIFY_QUIET_MINUTES, REQUEST_DAYS } from "./management-api";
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
const both = `${MANAGEMENT_SCOPES.read} ${MANAGEMENT_SCOPES.manage}`;

const clients = [
  {
    type: "machine",
    name: "Operator console",
    scopes: [MANAGEMENT_SCOPES.read, MANAGEMENT_SCOPES.manage],
    resources: [management],
  },
  {
    type: "machine",
    name: "Second console",
    scopes: [MANAGEMENT_SCOPES.read, MANAGEMENT_SCOPES.manage],
    resources: [management],
  },
  { type: "machine", name: "Reader", scopes: [MANAGEMENT_SCOPES.read], resources: [management] },
  { type: "machine", name: "CRM", scopes: ["crm"], resources: [api] },
  { type: "web", name: "App", redirectUris: [redirectUri], firstParty: true },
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

  const count = async (query: string, params: unknown[]) =>
    ((await h.sql(query, params)).rows[0] as { n: number }).n;

  let operator: string;
  let second: string;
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

    operator = await serviceToken("Operator console", management, both);
    second = await serviceToken("Second console", management, both);
    reader = await serviceToken("Reader", management, MANAGEMENT_SCOPES.read);
  });

  it("finds a person by email or id at once, without anything secret", async () => {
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

  it("never lets a sign-in ask for its scopes or its API", async () => {
    // An app allowed every scope the server offers, as one made without a scope list is.
    await h.sql("update oauth_clients set scopes = null where client_id = $1", [
      as("App").clientId,
    ]);
    const person = h.browser("203.0.113.151");
    await person.request("POST", "/api/auth/sign-in/email", {
      json: { email: personEmail, password: personPassword },
    });
    const verifier = randomBytes(32).toString("base64url");
    const authorize = (extra: Record<string, string>) =>
      person.request(
        "GET",
        `/api/auth/oauth2/authorize?${new URLSearchParams({
          response_type: "code",
          client_id: as("App").clientId,
          redirect_uri: redirectUri,
          scope: "openid",
          state: "s",
          code_challenge: createHash("sha256").update(verifier).digest("base64url"),
          code_challenge_method: "S256",
          ...extra,
        })}`,
      );
    const scoped = await authorize({ scope: `openid ${MANAGEMENT_SCOPES.read}` });
    expect(scoped.status).toBe(400);
    expect(((await scoped.json()) as { error: string }).error).toBe("invalid_scope");
    const targeted = await authorize({ resource: management });
    expect(((await targeted.json()) as { error: string }).error).toBe("invalid_target");

    const pushed = await h.browser("203.0.113.152").request("POST", "/api/auth/oauth2/par", {
      form: {
        response_type: "code",
        client_id: as("App").clientId,
        redirect_uri: redirectUri,
        scope: `openid ${MANAGEMENT_SCOPES.manage}`,
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
        code_challenge_method: "S256",
      },
      headers: { authorization: basic(as("App")) },
    });
    expect(pushed.status).toBe(400);

    // A service's own token is still issued.
    expect(await serviceToken("Reader", management, MANAGEMENT_SCOPES.read)).toBeTruthy();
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

  it("files a sign-out for an admin to decide, and does nothing until then", async () => {
    const browser = h.browser("203.0.113.153");
    await browser.request("POST", "/api/auth/sign-in/email", {
      json: { email: personEmail, password: personPassword },
    });
    const sessions = () =>
      count("select count(*)::int as n from sessions where user_id = $1", [personId]);
    const before = await sessions();
    expect(before).toBeGreaterThan(0);

    const sent = h.emails.length;
    const filed = await call("POST", "/users/sign-out", operator, { userId: personId });
    expect(filed.status).toBe(202);
    const request = filed.body.request as Record<string, unknown>;
    expect(request).toMatchObject({
      action: "user.sign_out",
      userId: personId,
      status: "pending",
      until: null,
      decidedAt: null,
    });
    const days = (Date.parse(String(request.expiresAt)) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(REQUEST_DAYS - 0.01);
    expect(await sessions()).toBe(before);
    expect(
      await count("select count(*)::int as n from admin_actions where target_user_id = $1", [
        personId,
      ]),
    ).toBe(0);

    // Asking again is the same request.
    const again = await call("POST", "/users/sign-out", operator, { userId: personId });
    expect((again.body.request as { id: string }).id).toBe(request.id);

    // The admins hear of it once, and asking again tells them nothing new.
    await h.settled();
    const told = h.emails.slice(sent).filter((email) => email.to === adminEmail);
    expect(told).toHaveLength(1);
    expect(told[0]?.subject).toBe(`A service's request is waiting for an admin · ${h.env.appName}`);
    expect(told[0]?.text).toContain(
      `Operator console asked to sign Pat Person (${personEmail}) out everywhere.`,
    );
    expect(told[0]?.text.split(/\s+/)).toContain(`${BASE_URL}/admin/requests`);
    expect(h.emails.slice(sent).map((email) => email.to)).not.toContain(personEmail);

    const status = await call("GET", `/requests/${request.id}`, operator);
    expect(status.status).toBe(200);
    expect(status.body.request).toMatchObject({ id: request.id, status: "pending" });
    // Another service, or a token without the manage scope, can't see it.
    expect((await call("GET", `/requests/${request.id}`, second)).status).toBe(404);
    expect((await call("GET", `/requests/${request.id}`, reader)).status).toBe(403);
    expect((await call("GET", `/requests/${randomUUID()}`, operator)).status).toBe(404);
    expect((await call("GET", "/requests/not-an-id", operator)).status).toBe(400);
  });

  it("files a disable with its end and reason, and checks them", async () => {
    const sent = h.emails.length;
    const until = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
    const filed = await call("POST", "/users/disable", operator, {
      userId: personId,
      until: until.toISOString(),
      reason: "Unpaid invoices",
    });
    expect(filed.status).toBe(202);
    expect(filed.body.request).toMatchObject({
      action: "user.disable",
      status: "pending",
      until: until.toISOString(),
    });
    // Filed within minutes of the sign-out: the admins' first email covers it.
    await h.settled();
    expect(h.emails.slice(sent).filter((email) => email.to === adminEmail)).toEqual([]);
    // The reason is for the admins: not in what the API shows.
    expect(JSON.stringify(filed.body)).not.toContain("Unpaid");
    expect((await call("GET", `/users?id=${personId}`, reader)).body.user).toMatchObject({
      status: "active",
    });

    for (const bad of [
      new Date(Date.now() - 60_000).toISOString(),
      new Date(Date.now() + 400 * 24 * 60 * 60 * 1000).toISOString(),
      "tomorrow",
    ]) {
      const refused = await call("POST", "/users/disable", operator, {
        userId: personId,
        until: bad,
      });
      expect(refused.status).toBe(400);
    }
    expect((await call("POST", "/users/disable", operator, { userId: randomUUID() })).status).toBe(
      404,
    );
  });

  it("only asks to enable an account a service's request disabled", async () => {
    const active = await call("POST", "/users/enable", operator, { userId: personId });
    expect(active.status).toBe(409);
    expect(active.body.error).toBe("not_disabled");

    // Disabled by an admin on the admin pages: it stays until an admin lifts it there.
    await h.sql("update users set banned = true where id = $1", [personId]);
    await h.sql(
      "insert into admin_actions (action, target_user_id, actor_user_id) values ('user.disable', $1, $2)",
      [personId, adminId],
    );
    const byAdmin = await call("POST", "/users/enable", operator, { userId: personId });
    expect(byAdmin.status).toBe(409);
    expect(byAdmin.body.error).toBe("disabled_by_admin");

    // Disabled by an approved request: a service may ask to lift it.
    await h.sql(
      "insert into admin_actions (action, target_user_id, actor_user_id, actor_client_id, created_at) values ('user.disable', $1, $2, $3, now() + interval '1 second')",
      [personId, adminId, as("Operator console").clientId],
    );
    expect((await call("POST", "/users/enable", operator, { userId: personId })).status).toBe(202);
    await h.sql("update users set banned = false where id = $1", [personId]);
  });

  it(`emails the admins again once the service was quiet for ${NOTIFY_QUIET_MINUTES} minutes`, async () => {
    await h.sql(
      "update management_requests set created_at = created_at - interval '1 hour' where client_id = $1",
      [as("Operator console").clientId],
    );
    await h.sql(
      "insert into users (email, name, email_verified) values ('lin@localtest.me', 'Lin Quiet', true)",
    );
    const lookup = await call("GET", "/users?email=lin%40localtest.me", reader);
    const linId = (lookup.body.user as { id: string }).id;
    const sent = h.emails.length;
    const filed = await call("POST", "/users/disable", operator, {
      userId: linId,
      reason: "Left the company",
    });
    expect(filed.status).toBe(202);
    await h.settled();
    const [told] = h.emails.slice(sent).filter((email) => email.to === adminEmail);
    expect(told?.text).toContain(
      "Operator console asked to disable Lin Quiet (lin@localtest.me), until an admin enables it.",
    );
    expect(told?.text).toContain("Their reason: Left the company");
    expect(told?.text).toMatch(/\d+ requests are waiting for an administrator now/);
  });

  it("lists a service's own requests, by status, account and when they settled", async () => {
    const all = await call("GET", "/requests", operator);
    expect(all.status).toBe(200);
    expect(all.body).toMatchObject({ page: 1, pageCount: 1 });
    const requests = all.body.requests as { id: string; userId: string; status: string }[];
    expect(requests.length).toBe(all.body.total);
    expect(requests.length).toBeGreaterThan(1);

    const pending = await call("GET", "/requests?status=pending", operator);
    expect(
      (pending.body.requests as { status: string }[]).every((r) => r.status === "pending"),
    ).toBe(true);
    const theirs = await call("GET", `/requests?userId=${personId}`, operator);
    expect((theirs.body.requests as { userId: string }[]).every((r) => r.userId === personId)).toBe(
      true,
    );
    // Nothing of theirs is decided yet.
    const settled = await call(
      "GET",
      `/requests?since=${encodeURIComponent(new Date(0).toISOString())}`,
      operator,
    );
    expect(settled.body.requests).toEqual([]);

    // Another service sees only its own, and a read-only token none.
    const other = await call("GET", "/requests", second);
    expect(
      (other.body.requests as { id: string }[]).some((r) => requests.some((m) => m.id === r.id)),
    ).toBe(false);
    expect((await call("GET", "/requests", reader)).status).toBe(403);
    for (const bad of ["status=done", "page=0", "page=x", "userId=nope", "since=yesterday"]) {
      expect((await call("GET", `/requests?${bad}`, operator)).status).toBe(400);
    }
  });

  it(`keeps at most ${MAX_PENDING_PER_CLIENT} requests waiting per service`, async () => {
    await h.sql(
      "insert into users (email, name, email_verified) select 'bulk' || g || '@localtest.me', 'Bulk', true from generate_series(1, $1::int) g",
      [MAX_PENDING_PER_CLIENT],
    );
    await h.sql(
      `insert into management_requests (action, target_user_id, client_id, expires_at)
       select 'user.sign_out', id, $1, now() + interval '1 day' from users where email like 'bulk%'`,
      [as("Second console").clientId],
    );
    const refused = await call("POST", "/users/sign-out", second, { userId: personId });
    expect(refused.status).toBe(429);
    expect(refused.body.error).toBe("too_many_pending");
    // Another service is unaffected.
    expect((await call("POST", "/users/sign-out", operator, { userId: personId })).status).toBe(
      202,
    );
  });
});
