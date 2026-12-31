import { createLocalJWKSet, decodeProtectedHeader, type JSONWebKeySet, jwtVerify } from "jose";
import { beforeEach, describe, expect, it } from "vitest";
import {
  BASE_URL,
  createHarness,
  linkIn,
  type WebhookDeliveryRow,
} from "@/shared/auth/test-harness";
import { totp } from "@/shared/auth/test-totp";
import { createWebhookSender, RETRY_DELAYS_MS } from "./delivery";
import { createWebhookEvents } from "./emitter";
import { announceDisableLapses } from "./lapses";
import type { DeliveryResult } from "./transport";

type Harness = Awaited<ReturnType<typeof createHarness>>;

const password = "correct horse battery staple";
const HOOK_URL = "https://billing.example.com/identity-events";
const RISC = "https://schemas.openid.net/secevent/risc/event-type";

type Row = WebhookDeliveryRow;

async function setUp(
  options: { events?: readonly string[]; personal?: boolean; organizations?: string[] } = {},
) {
  const h = await createHarness();
  const { webhookId, deliveries: rows } = await h.webhookReceiver(options);
  return { h, webhookId, turn: h.turnWebhooks, rows };
}

/** A sender on a clock the test moves, sending to a receiver that answers what it's told. */
function senderFor(h: Harness) {
  // A little ahead of the events the test writes first, so they're due.
  const clock = { now: new Date(Date.now() + 5000) };
  const sent: { url: string; token: string }[] = [];
  const answers: DeliveryResult[] = [];
  const sender = createWebhookSender({
    database: h.database,
    env: h.env,
    enabled: h.webhookSettings,
    sign: async (event) => (await h.auth.api.signSecurityEvent({ body: event })).token,
    send: async (url, token) => {
      sent.push({ url, token });
      return answers.shift() ?? { kind: "answered", status: 202 };
    },
    sendEmail: h.sendEmail,
    now: () => clock.now,
  });
  const later = (ms: number) => {
    clock.now = new Date(clock.now.getTime() + ms);
  };
  return { sender, sent, answers, later };
}

async function admin(h: Harness) {
  await h.sql(
    "insert into users (name, email, email_verified, role) values ('Ada Admin', 'ada@example.com', true, 'admin')",
  );
}

const disabledEvent = (h: Harness, userId = crypto.randomUUID()) =>
  h.webhooks.emit("user.disabled", { user_id: userId, actor_user_id: crypto.randomUUID() });

describe("delivering webhooks", () => {
  it("signs a Security Event Token with the server's keys, for the service's client ID", async () => {
    const { h, rows } = await setUp();
    const { sender, sent } = senderFor(h);
    const userId = crypto.randomUUID();
    disabledEvent(h, userId);
    await h.settled();

    expect(await sender.runDue()).toBe(1);
    const [{ url, token } = { url: "", token: "" }] = sent;
    expect(url).toBe(HOOK_URL);
    const jwks = (await (
      await h.browser().request("GET", "/api/auth/jwks")
    ).json()) as JSONWebKeySet;
    const { payload, protectedHeader } = await jwtVerify(token, createLocalJWKSet(jwks), {
      issuer: BASE_URL,
      audience: "billing",
      typ: "secevent+jwt",
      algorithms: ["RS256"],
    });
    expect(protectedHeader.kid).toBe(jwks.keys[0]?.kid);
    const [row] = await rows();
    expect(payload).toMatchObject({ jti: row?.jti, iat: expect.any(Number) });
    expect(payload.exp).toBeUndefined();
    expect(payload.events).toEqual({
      [`${RISC}/account-disabled`]: {
        user_id: userId,
        actor_user_id: expect.any(String),
        subject: { format: "opaque", id: userId },
        event_timestamp: expect.any(Number),
        occurred_at: expect.any(String),
      },
    });
    expect(row).toMatchObject({ status: "delivered", attempts: 1, last_status: 202 });

    expect(await sender.runDue()).toBe(0);
  });

  it("names our own events under the issuer", async () => {
    const { h } = await setUp();
    const { sender, sent } = senderFor(h);
    h.webhooks.emit("trusted_origin.added", { origin: "https://shop.example.com" });
    await h.settled();
    await sender.runDue();
    const header = decodeProtectedHeader(sent[0]?.token ?? "");
    expect(header.typ).toBe("secevent+jwt");
    const [, body = ""] = (sent[0]?.token ?? "").split(".");
    const claims = JSON.parse(Buffer.from(body, "base64url").toString()) as {
      events: Record<string, unknown>;
    };
    expect(Object.keys(claims.events)).toEqual([`${BASE_URL}/events/trusted_origin.added`]);
  });

  it("retries after 15 minutes, 1 hour and 8 hours, then tells the admins it failed", async () => {
    const { h, rows } = await setUp();
    await admin(h);
    const { sender, sent, answers, later } = senderFor(h);
    disabledEvent(h);
    await h.settled();
    answers.push(
      { kind: "answered", status: 503 },
      { kind: "timeout" },
      { kind: "answered", status: 429 },
      { kind: "unreachable" },
    );

    await sender.runDue();
    for (const delay of RETRY_DELAYS_MS) {
      later(delay - 1000);
      expect(await sender.runDue()).toBe(0);
      later(1000);
      expect(await sender.runDue()).toBe(1);
    }
    expect(sent).toHaveLength(4);
    const jtis = sent.map(({ token }) => {
      const [, body = ""] = token.split(".");
      return (JSON.parse(Buffer.from(body, "base64url").toString()) as { jti: string }).jti;
    });
    expect(new Set(jtis).size).toBe(1);

    const [row] = await rows();
    expect(row).toMatchObject({ status: "failed", attempts: 4, last_problem: "unreachable" });
    const [email] = h.emails.filter((each) => each.to === "ada@example.com");
    expect(email?.subject).toContain("A webhook couldn't be delivered");
    expect(email?.text).toContain("user.disabled");
    expect(email?.text).toContain("Billing console");
    expect(email?.text).toContain("tried 4 times");
  });

  it("stops at a refusal, but not when the receiver's keys are behind", async () => {
    const { h, rows } = await setUp();
    await admin(h);
    const { sender, answers } = senderFor(h);
    disabledEvent(h);
    disabledEvent(h);
    await h.settled();
    answers.push(
      { kind: "answered", status: 400, err: "invalid_key" },
      { kind: "answered", status: 400, err: "invalid_audience" },
    );
    await sender.runDue();

    const statuses = (await rows()).map((row) => [row.status, row.last_problem]).sort();
    expect(statuses).toEqual([
      ["pending", "invalid_key"],
      ["refused", "invalid_audience"],
    ]);
    // One email for the webhook's failures within an hour.
    const before = h.emails.length;
    disabledEvent(h);
    await h.settled();
    answers.push({ kind: "answered", status: 410 });
    await sender.runDue();
    await h.settled();
    expect(h.emails.length).toBe(before);
    expect(h.emails.filter((each) => each.to === "ada@example.com")).toHaveLength(1);
  });

  it("writes nothing while webhooks are off, and holds what waits until they're on", async () => {
    const { h, turn, rows } = await setUp();
    const { sender, answers, later } = senderFor(h);
    disabledEvent(h);
    await h.settled();
    answers.push({ kind: "answered", status: 500 });
    await sender.runDue();

    await turn(false);
    disabledEvent(h);
    expect(await rows()).toHaveLength(1);
    later(RETRY_DELAYS_MS[0]);
    expect(await sender.runDue()).toBe(0);

    await turn(true);
    expect(await sender.runDue()).toBe(1);
    expect((await rows())[0]).toMatchObject({ status: "delivered", attempts: 2 });
  });

  it("sends only the event types a webhook chose", async () => {
    const { h, rows } = await setUp({ events: ["client.created"] });
    disabledEvent(h);
    h.webhooks.emit("client.created", { client_id: "crm", kind: "web", origin: "admins" });
    expect((await rows()).map((row) => row.event_type)).toEqual(["client.created"]);
  });

  it("adds the person's email and name only for a webhook that asked", async () => {
    const plain = await setUp();
    const personal = await setUp({ personal: true });
    for (const { h } of [plain, personal]) {
      await admin(h);
      const { rows } = await h.sql("select id from users");
      disabledEvent(h, (rows[0] as { id: string }).id);
    }
    expect((await plain.rows())[0]?.payload).not.toHaveProperty("email");
    expect((await personal.rows())[0]?.payload).toMatchObject({
      email: "ada@example.com",
      email_verified: true,
      name: "Ada Admin",
    });
  });

  it("has the event stored once emit resolves, so an admin's action can answer after it", async () => {
    const { h, webhookId } = await setUp();
    await disabledEvent(h);
    const { rows } = await h.sql(
      "select event_type from webhook_deliveries where webhook_id = $1",
      [webhookId],
    );
    expect(rows).toEqual([{ event_type: "user.disabled" }]);
  });

  it("tries a refused insert again before it drops the event", async () => {
    const { h, rows } = await setUp();
    let refusals = 1;
    // The database refuses the first insert only.
    const flaky = new Proxy(h.database, {
      get(target, key, receiver) {
        if (key === "insert" && refusals > 0) {
          refusals -= 1;
          return () => {
            throw Object.assign(new Error("connection reset"), { code: "ECONNRESET" });
          };
        }
        return Reflect.get(target, key, receiver);
      },
    });
    const events = createWebhookEvents({
      database: flaky,
      enabled: h.webhookSettings,
      retryDelaysMs: [0],
    });
    await events.emit("user.enabled", { user_id: crypto.randomUUID() });
    expect((await rows()).map((row) => row.event_type)).toEqual(["user.enabled"]);
  });

  it("sends account events to a webhook limited to organizations only for their people", async () => {
    const h = await createHarness();
    const { rows: made } = await h.sql(
      "insert into organizations (name) values ('Acme') returning id",
    );
    const acme = (made[0] as { id: string }).id;
    await h.sql(
      "insert into organization_domains (organization_id, domain, verified_at) values ($1, 'acme.com', now()), ($1, 'acme.dev', null)",
      [acme],
    );
    const { deliveries } = await h.webhookReceiver({ organizations: [acme] });
    const { rows: people } = await h.sql(
      `insert into users (name, email, email_verified, role) values
        ('Ada', 'ada@sales.acme.com', true, 'user'),
        ('Bea', 'bea@acme.dev', true, 'user'),
        ('Cy', 'cy@example.com', true, 'user'),
        ('Dee', 'dee@acme.com', true, 'admin')
      returning id, email`,
    );
    const idOf = (email: string) =>
      (people as { id: string; email: string }[]).find((p) => p.email === email)?.id ?? "";
    for (const person of people as { id: string }[]) {
      await h.webhooks.emit("user.disabled", { user_id: person.id });
    }
    await h.webhooks.emit("access.removed", { user_id: idOf("cy@example.com"), client_id: "crm" });
    // A deleted person as they were: without a role, nobody can say they weren't an admin.
    const gone = { email: "eve@acme.com", emailVerified: true, name: "Eve" };
    await h.webhooks.emit("user.deleted", { user_id: "eve" }, { person: gone });
    await h.webhooks.emit(
      "user.deleted",
      { user_id: "fay" },
      { person: { ...gone, role: "user" } },
    );
    await h.webhooks.emit("client.created", { client_id: "crm", kind: "web", origin: "admins" });

    // Only Ada: at a verified domain (below it counts), not an unproven one, nobody else's, and
    // never a server admin. Events about apps aren't about an account. In any order: emits a
    // moment apart can share a timestamp.
    const sent = (await deliveries()).map((row) => [row.event_type, row.payload.user_id]);
    expect(sent).toHaveLength(3);
    expect(sent).toEqual(
      expect.arrayContaining([
        ["user.disabled", idOf("ada@sales.acme.com")],
        ["user.deleted", "fay"],
        ["client.created", undefined],
      ]),
    );
  });

  it("dates an event when it happened, and announces a timed disable's end once", async () => {
    const { h, rows } = await setUp();
    const ended = new Date(Date.now() - 60_000);
    const { rows: made } = await h.sql(
      "insert into users (name, email, banned, ban_expires) values ('Ada', 'ada@example.com', true, $1) returning id",
      [ended],
    );
    const ada = (made[0] as { id: string }).id;

    expect(await announceDisableLapses(h.database, h.webhooks)).toBe(1);
    expect(await announceDisableLapses(h.database, h.webhooks)).toBe(0);
    expect((await rows()).map((row) => [row.event_type, row.payload])).toEqual([
      [
        "user.enabled",
        expect.objectContaining({
          user_id: ada,
          expired: true,
          occurred_at: ended.toISOString(),
          event_timestamp: Math.floor(ended.getTime() / 1000),
        }),
      ],
    ]);
  });
});

describe("webhook events from the server's flows", () => {
  let h: Harness;
  let rows: () => Promise<Row[]>;
  let nextIp = 1;

  async function person(email: string) {
    const browser = h.browser(`198.51.100.${nextIp++}`);
    await browser.request("POST", "/api/auth/sign-up/email", {
      json: { email, password, name: email.split("@")[0] },
    });
    await browser.request("GET", linkIn(h.emails.at(-1)));
    const { rows: found } = await h.sql("select id from users where email = $1", [email]);
    return { id: (found[0] as { id: string }).id, email, browser };
  }

  const eventsFor = async (userId: string) =>
    (await rows())
      .filter((row) => row.payload.user_id === userId)
      .map((row) => [row.event_type, row.payload]);

  beforeEach(async () => {
    ({ h, rows } = await setUp({ personal: true }));
  });

  it("tells of a new account, its email confirmed, and its first sign-in", async () => {
    const bea = await person("bea@example.com");
    const events = await eventsFor(bea.id);
    expect(events).toHaveLength(3);
    // Stored independently: the confirmation and the sign-in it starts may come in either order.
    expect(events[0]).toEqual([
      "user.created",
      expect.objectContaining({ via: "sign_up", email: "bea@example.com", name: "bea" }),
    ]);
    expect(events).toEqual(
      expect.arrayContaining([
        [
          "user.updated",
          expect.objectContaining({ changed: ["email_verified"], email_verified: true }),
        ],
        ["user.signed_in", expect.objectContaining({ auth_methods: "email" })],
      ]),
    );
  });

  it("tells of the person's own password, two-factor and sign-out everywhere", async () => {
    const cy = await person("cy@example.com");
    const before = (await eventsFor(cy.id)).length;
    await cy.browser.request("POST", "/api/auth/change-password", {
      json: { currentPassword: password, newPassword: `${password}!` },
    });
    const enabled = (await (
      await cy.browser.request("POST", "/api/auth/two-factor/enable", {
        json: { password: `${password}!` },
      })
    ).json()) as { totpURI: string };
    await cy.browser.request("POST", "/api/auth/two-factor/verify-totp", {
      json: { code: totp(enabled.totpURI) },
    });
    await cy.browser.request("POST", "/api/auth/revoke-sessions");

    const changes = (await eventsFor(cy.id)).slice(before).map(([type, payload]) => {
      const { credential_type, change_type, initiating_entity } = payload as Record<
        string,
        unknown
      >;
      return [type, credential_type, change_type, initiating_entity];
    });
    expect(changes).toEqual([
      ["user.credential_changed", "password", "update", "user"],
      ["user.credential_changed", "app", "create", "user"],
      ["user.signed_out_everywhere", undefined, undefined, "user"],
    ]);
  });

  it("tells of a two-factor sign-in only once the code is right", async () => {
    const dee = await person("dee@example.com");
    const enabled = (await (
      await dee.browser.request("POST", "/api/auth/two-factor/enable", { json: { password } })
    ).json()) as { totpURI: string };
    await dee.browser.request("POST", "/api/auth/two-factor/verify-totp", {
      json: { code: totp(enabled.totpURI) },
    });
    const signIns = async () =>
      (await eventsFor(dee.id)).filter(([type]) => type === "user.signed_in").length;
    const before = await signIns();

    const browser = h.browser("198.51.100.251");
    const passwordOnly = await browser.request("POST", "/api/auth/sign-in/email", {
      json: { email: dee.email, password },
    });
    expect(await passwordOnly.json()).toMatchObject({ twoFactorRedirect: true });
    expect(await signIns()).toBe(before);

    await browser.request("POST", "/api/auth/two-factor/verify-totp", {
      json: { code: totp(enabled.totpURI) },
    });
    expect(await signIns()).toBe(before + 1);
  });

  it("tells of a password reset through the emailed link", async () => {
    const fay = await person("fay@example.com");
    const before = (await eventsFor(fay.id)).length;
    const browser = h.browser("198.51.100.250");
    await browser.request("POST", "/api/auth/request-password-reset", {
      json: { email: fay.email, redirectTo: "/reset-password" },
    });
    const landed = new URL(
      (await browser.request("GET", linkIn(h.emails.at(-1)))).headers.get("location") ?? "",
      BASE_URL,
    );
    await browser.request("POST", "/api/auth/reset-password", {
      json: { token: landed.searchParams.get("token"), newPassword: `${password}?` },
    });

    expect((await eventsFor(fay.id)).slice(before)).toEqual([
      [
        "user.credential_changed",
        expect.objectContaining({ credential_type: "password", change_type: "update" }),
      ],
    ]);
  });

  it("tells of clients an admin adds and removes", async () => {
    const admin = await person("ops@example.com");
    await h.sql("update users set role = 'admin' where id = $1", [admin.id]);
    const headers = new Headers({
      cookie: [...admin.browser.jar].map(([name, value]) => `${name}=${value}`).join("; "),
    });
    const client = await h.auth.api.adminCreateOAuthClient({
      headers,
      body: {
        client_name: "CRM",
        redirect_uris: ["https://crm.example.com/callback"],
        token_endpoint_auth_method: "client_secret_basic",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      },
    });
    await h.auth.api.deleteOAuthClient({ headers, body: { client_id: client.client_id } });

    const events = (await rows())
      .filter((row) => !row.event_type.startsWith("user."))
      .map((row) => [row.event_type, row.payload.client_id, row.payload]);
    expect(events).toEqual([
      [
        "client.created",
        client.client_id,
        expect.objectContaining({ kind: "web", origin: "admins", actor_user_id: admin.id }),
      ],
      ["client.deleted", client.client_id, expect.objectContaining({ actor_user_id: admin.id })],
    ]);
  });
});
