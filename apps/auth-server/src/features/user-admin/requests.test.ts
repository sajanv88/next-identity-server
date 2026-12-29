// Deciding what services asked the management API to do, against the real auth configuration
// (PGlite): an approval carries the request out as the Users screen would, a denial does
// nothing, and whatever has changed since the request was filed stops an approval.

import { listAdminActions } from "@repo/db";
import { beforeAll, describe, expect, it } from "vitest";
import { machineClientDefaults } from "@/shared/auth/oidc-client-defaults";
import { BASE_URL, createHarness, linkIn, testOAuth } from "@/shared/auth/test-harness";
import { MANAGEMENT_SCOPES, managementResource } from "@/shared/config/management";
import { parseForm } from "@/shared/validation/field-errors";
import { DecideRequestSchema } from "./schemas/requests";
import type { AdminDeps } from "./server/manage";
import { decideRequest } from "./server/requests";

type Harness = Awaited<ReturnType<typeof createHarness>>;

const password = "correct horse battery staple";
const management = managementResource(BASE_URL);
const oauth = testOAuth({
  resources: [management],
  apiScopes: [MANAGEMENT_SCOPES.read, MANAGEMENT_SCOPES.manage],
  managementResource: management,
});

describe("decide request form", () => {
  const requestId = "6f1c1a1e-2b3c-4d5e-8f90-123456789abc";

  it("takes a decision and a short one-line note", () => {
    expect(
      parseForm(DecideRequestSchema, { requestId, decision: "deny", note: "  not yet  " }),
    ).toEqual({ ok: true, value: { requestId, decision: "deny", note: "not yet" } });
    expect(
      parseForm(DecideRequestSchema, { requestId, decision: "approve", note: "a\nb" }),
    ).toMatchObject({ ok: false, errors: { note: "Write the note on one line." } });
  });
});

describe("deciding service requests", () => {
  let h: Harness;
  let deps: AdminDeps;
  let otherAdmin: AdminDeps;
  let service: { clientId: string; secret: string };
  let token: string;
  let nextIp = 1;

  async function person(email: string) {
    const browser = h.browser(`198.51.100.${nextIp++}`);
    await browser.request("POST", "/api/auth/sign-up/email", {
      json: { email, password, name: email.split("@")[0] },
    });
    await browser.request("GET", linkIn(h.emails.at(-1)));
    const { rows } = await h.sql("select id from users where email = $1", [email]);
    return { id: (rows[0] as { id: string }).id, email, browser };
  }

  async function admin(email: string) {
    const found = await person(email);
    await h.sql("update users set role = 'admin' where id = $1", [found.id]);
    const deps: AdminDeps = {
      call: found.browser.caller(),
      db: h.database,
      actor: { userId: found.id },
      sendEmail: h.sendEmail,
      webhooks: h.webhooks,
      env: h.env,
    };
    return { ...found, deps };
  }

  const signIn = (email: string) =>
    h.browser(`198.51.100.${nextIp++}`).request("POST", "/api/auth/sign-in/email", {
      json: { email, password },
    });

  /** Files a request as the service; returns its id. */
  async function ask(path: string, json: Record<string, unknown>): Promise<string> {
    const response = await h
      .browser(`192.0.2.${nextIp++}`)
      .request("POST", `/api/auth/management${path}`, {
        json,
        headers: { authorization: `Bearer ${token}` },
      });
    const body = (await response.json()) as { request?: { id: string } };
    if (response.status !== 202 || !body.request) {
      throw new Error(`${path}: ${response.status} ${JSON.stringify(body)}`);
    }
    return body.request.id;
  }

  /** The request as the service sees it. */
  async function status(id: string) {
    const response = await h
      .browser(`192.0.2.${nextIp++}`)
      .request("GET", `/api/auth/management/requests/${id}`, {
        headers: { authorization: `Bearer ${token}` },
      });
    return ((await response.json()) as { request: Record<string, unknown> }).request;
  }

  const history = async (id: string) =>
    (await listAdminActions(h.database, id)).map((e) => [
      e.action,
      e.actorUserId !== null,
      e.actorClientId,
    ]);

  beforeAll(async () => {
    h = await createHarness({ oauth });
    const first = await admin("ops@example.com");
    deps = first.deps;
    otherAdmin = (await admin("ops2@example.com")).deps;

    const cookie = [...first.browser.jar].map(([name, value]) => `${name}=${value}`).join("; ");
    const scopes = [MANAGEMENT_SCOPES.read, MANAGEMENT_SCOPES.manage];
    const client = await h.auth.api.adminCreateOAuthClient({
      headers: new Headers({ cookie }),
      body: { ...machineClientDefaults(scopes), client_name: "Platform", resources: [management] },
    });
    service = { clientId: client.client_id, secret: client.client_secret ?? "" };
    const response = await h.browser("198.51.100.250").request("POST", "/api/auth/oauth2/token", {
      form: { grant_type: "client_credentials", resource: management, scope: scopes.join(" ") },
      headers: {
        authorization: `Basic ${Buffer.from(`${service.clientId}:${service.secret}`).toString("base64")}`,
      },
    });
    token = ((await response.json()) as { access_token: string }).access_token;
  });

  it("does nothing on a denial, and the service sees the note", async () => {
    const ada = await person("ada@example.com");
    const id = await ask("/users/sign-out", { userId: ada.id });

    expect(await decideRequest(deps, { requestId: id, decision: "deny", note: "Ask Sam" })).toEqual(
      { ok: true },
    );
    expect(await status(id)).toMatchObject({ status: "denied", note: "Ask Sam" });
    expect(await history(ada.id)).toEqual([]);
    expect((await signIn(ada.email)).status).toBe(200);
    // Decided once: a second decision is refused.
    expect(await decideRequest(deps, { requestId: id, decision: "approve", note: "" })).toEqual({
      ok: false,
      problem: "decided",
    });
  });

  it("signs out everywhere on approval, recording the admin and the service", async () => {
    const bea = await person("bea@example.com");
    const id = await ask("/users/sign-out", { userId: bea.id });
    expect(await decideRequest(deps, { requestId: id, decision: "approve", note: "" })).toEqual({
      ok: true,
    });

    const { rows } = await h.sql("select count(*)::int as n from sessions where user_id = $1", [
      bea.id,
    ]);
    expect(rows).toEqual([{ n: 0 }]);
    expect(await status(id)).toMatchObject({ status: "approved" });
    expect(await history(bea.id)).toEqual([["user.sign_out", true, service.clientId]]);
  });

  it("disables until the date asked for, then lifts it on an approved enable", async () => {
    const cal = await person("cal@example.com");
    const until = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
    const disable = await ask("/users/disable", {
      userId: cal.id,
      until: until.toISOString(),
      reason: "Chargeback",
    });
    const sent = h.emails.length;
    expect(
      await decideRequest(deps, { requestId: disable, decision: "approve", note: "" }),
    ).toEqual({ ok: true });
    expect((await signIn(cal.email)).status).toBe(403);
    const { rows } = await h.sql("select ban_reason, ban_expires from users where id = $1", [
      cal.id,
    ]);
    const [user] = rows as { ban_reason: string; ban_expires: Date }[];
    expect(user?.ban_reason).toBe("Chargeback");
    expect(Math.abs((user?.ban_expires.getTime() ?? 0) - until.getTime())).toBeLessThan(5000);
    await h.settled();
    expect(h.emails.slice(sent).map((email) => [email.to, email.subject])).toEqual([
      [cal.email, expect.stringContaining("Your account has been disabled")],
    ]);

    const enable = await ask("/users/enable", { userId: cal.id });
    expect(await decideRequest(deps, { requestId: enable, decision: "approve", note: "" })).toEqual(
      { ok: true },
    );
    expect((await signIn(cal.email)).status).toBe(200);
    expect((await history(cal.id)).map(([action]) => action)).toEqual([
      "user.enable",
      "user.disable",
    ]);
  });

  it("stops an approval when the account changed since: an admin now, or disabled by an admin", async () => {
    const dee = await person("dee@example.com");
    const signOut = await ask("/users/sign-out", { userId: dee.id });
    await h.sql("update users set role = 'admin' where id = $1", [dee.id]);
    expect(
      await decideRequest(deps, { requestId: signOut, decision: "approve", note: "" }),
    ).toEqual({ ok: false, problem: "admin-account" });
    // Still waiting, for an admin to deny.
    expect(await status(signOut)).toMatchObject({ status: "pending" });
    expect(await decideRequest(deps, { requestId: signOut, decision: "deny", note: "" })).toEqual({
      ok: true,
    });

    const eve = await person("eve@example.com");
    const disable = await ask("/users/disable", { userId: eve.id });
    await decideRequest(deps, { requestId: disable, decision: "approve", note: "" });
    const enable = await ask("/users/enable", { userId: eve.id });
    // Meanwhile an admin disables the account again on the admin pages.
    await h.sql(
      "insert into admin_actions (action, target_user_id, actor_user_id) values ('user.disable', $1, $2)",
      [eve.id, deps.actor.userId],
    );
    expect(await decideRequest(deps, { requestId: enable, decision: "approve", note: "" })).toEqual(
      { ok: false, problem: "disabled-by-admin" },
    );
    expect((await signIn(eve.email)).status).toBe(403);
  });

  it("stops an approval once the service is disabled, or the request has expired", async () => {
    const fay = await person("fay@example.com");
    const first = await ask("/users/sign-out", { userId: fay.id });
    await h.sql("update oauth_clients set disabled = true where client_id = $1", [
      service.clientId,
    ]);
    expect(await decideRequest(deps, { requestId: first, decision: "approve", note: "" })).toEqual({
      ok: false,
      problem: "service-gone",
    });
    await h.sql("update oauth_clients set disabled = false where client_id = $1", [
      service.clientId,
    ]);

    await h.sql(
      "update management_requests set expires_at = now() - interval '1 minute' where id = $1",
      [first],
    );
    expect(await decideRequest(deps, { requestId: first, decision: "approve", note: "" })).toEqual({
      ok: false,
      problem: "decided",
    });
    expect(await status(first)).toMatchObject({ status: "expired" });
  });

  it("takes one decision when two admins decide at once", async () => {
    const gil = await person("gil@example.com");
    const id = await ask("/users/sign-out", { userId: gil.id });
    const results = await Promise.all([
      decideRequest(deps, { requestId: id, decision: "approve", note: "" }),
      decideRequest(otherAdmin, { requestId: id, decision: "deny", note: "" }),
    ]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok)).toEqual([{ ok: false, problem: "decided" }]);
  });
});
