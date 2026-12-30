// The webhooks screen's server functions against the real auth configuration (PGlite), with
// the receiver played by a stubbed send.
import { claimWebhookDeliveries, endWebhookDelivery, queueWebhookDeliveries } from "@repo/db";
import { decodeJwt } from "jose";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_CLIENT_OWNER } from "@/shared/auth/auth-config";
import { createHarness } from "@/shared/auth/test-harness";
import { parseForm } from "@/shared/validation/field-errors";
import { carriesPersonalData, WEBHOOK_EVENT_TYPES } from "@/shared/webhooks/events";
import type { DeliveryResult } from "@/shared/webhooks/transport";
import { VERIFICATION_EVENT_TYPE } from "@/shared/webhooks/verification";
import { EVENT_GROUPS } from "./event-groups";
import { AddWebhookSchema } from "./schemas/webhook";
import { eventPreviews } from "./server/previews";
import {
  addWebhook,
  editWebhook,
  removeWebhook,
  resendDelivery,
  sendTestEvent,
  setWebhookEnabled,
  setWebhooksOn,
  type WebhookAdminDeps,
  webhookPageData,
  webhooksScreenData,
} from "./server/webhooks";

type Harness = Awaited<ReturnType<typeof createHarness>>;

const URL = "https://billing.example.com/identity-events";

describe("the add-webhook form", () => {
  const parse = (values: Record<string, unknown>) =>
    parseForm(AddWebhookSchema, {
      clientId: "billing",
      url: URL,
      events: ["user.created"],
      includePersonalData: false,
      organizationIds: [],
      ...values,
    });

  it("takes a service, a URL and the events, each once", () => {
    expect(parse({ events: ["user.created", "user.created", "user.deleted"] })).toEqual({
      ok: true,
      value: {
        clientId: "billing",
        url: URL,
        events: ["user.created", "user.deleted"],
        includePersonalData: false,
        organizationIds: [],
      },
    });
  });

  it("refuses no events, an event it doesn't know, and a URL that isn't one", () => {
    expect(parse({ events: [] })).toMatchObject({
      ok: false,
      errors: { events: expect.any(String) },
    });
    expect(parse({ events: ["user.hacked"] })).toMatchObject({ ok: false });
    expect(parse({ url: "billing.example.com" })).toMatchObject({
      ok: false,
      errors: { url: expect.any(String) },
    });
  });
});

describe("the dialogs' events", () => {
  it("offers every event once, with a preview without and with personal data", () => {
    const offered = EVENT_GROUPS.flatMap((group) => group.events.map((event) => event.type));
    expect([...offered].sort()).toEqual([...WEBHOOK_EVENT_TYPES].sort());

    const previews = eventPreviews("https://auth.example.com");
    for (const type of WEBHOOK_EVENT_TYPES) {
      const plain = JSON.parse(previews[type].plain);
      const personal = JSON.parse(previews[type].personal);
      expect(plain.iss).toBe("https://auth.example.com");
      const [payload] = Object.values(personal.events) as Record<string, unknown>[];
      expect(JSON.stringify(plain)).not.toContain("alice@acme.example");
      expect(payload?.email === "alice@acme.example").toBe(carriesPersonalData(type));
    }
  });
});

describe("the webhooks screen", () => {
  let h: Harness;
  let adminId: string;
  let answers: DeliveryResult[];
  let sent: { url: string; token: string }[];
  let kick: ReturnType<typeof vi.fn<() => void>>;
  let deps: WebhookAdminDeps;

  async function service(clientId: string, overrides: { disabled?: boolean; web?: boolean } = {}) {
    await h.sql(
      "insert into oauth_clients (client_id, name, redirect_uris, grant_types, reference_id, disabled) values ($1, $2, '{}', $3, $4, $5)",
      [
        clientId,
        `Service ${clientId}`,
        overrides.web ? ["authorization_code"] : ["client_credentials"],
        ADMIN_CLIENT_OWNER,
        overrides.disabled ?? false,
      ],
    );
  }

  const input = (overrides = {}) => ({
    clientId: "billing",
    url: URL,
    events: ["user.created", "user.deleted"] as ("user.created" | "user.deleted")[],
    includePersonalData: false,
    organizationIds: [] as string[],
    ...overrides,
  });

  beforeEach(async () => {
    h = await createHarness();
    const { rows } = await h.sql(
      "insert into users (name, email, role, email_verified) values ('Ada', 'ada@example.com', 'admin', true) returning id",
    );
    adminId = (rows[0] as { id: string }).id;
    answers = [];
    sent = [];
    kick = vi.fn<() => void>();
    deps = {
      database: h.database,
      env: { isProduction: false },
      sign: async (event) => (await h.auth.api.signSecurityEvent({ body: event })).token,
      send: async (url, token) => {
        sent.push({ url, token });
        return answers.shift() ?? { kind: "answered", status: 204 };
      },
      settings: h.webhookSettings,
      sender: { kick },
    };
    await service("billing");
  });

  it("saves a webhook only once its URL answered a verification event", async () => {
    answers = [{ kind: "answered", status: 404 }, { kind: "timeout" }];
    expect(await addWebhook(deps, adminId, input())).toEqual({
      kind: "unverified",
      verification: { ok: false, status: 404, problem: "refused" },
    });
    expect(await addWebhook(deps, adminId, input())).toMatchObject({
      kind: "unverified",
      verification: { problem: "timeout" },
    });
    expect((await webhooksScreenData(h.database)).webhooks).toEqual([]);

    const added = await addWebhook(deps, adminId, input());
    expect(added).toMatchObject({ kind: "added" });
    const claims = decodeJwt(sent.at(-1)?.token ?? "");
    expect(claims).toMatchObject({ aud: "billing" });
    expect(claims.events).toEqual({ [VERIFICATION_EVENT_TYPE]: { state: expect.any(String) } });

    const screen = await webhooksScreenData(h.database);
    expect(screen.webhooks).toEqual([
      expect.objectContaining({
        url: URL,
        service: "Service billing",
        events: ["user.created", "user.deleted"],
        enabled: true,
        failing: false,
      }),
    ]);
    expect(screen.services).toEqual([{ clientId: "billing", name: "Service billing" }]);
  });

  it("refuses an app, a service that's off, a URL it won't send to, and the same URL twice", async () => {
    await service("crm", { web: true });
    await service("old", { disabled: true });
    expect(await addWebhook(deps, adminId, input({ clientId: "crm" }))).toEqual({
      kind: "problem",
      problem: "service",
    });
    expect(await addWebhook(deps, adminId, input({ clientId: "old" }))).toEqual({
      kind: "problem",
      problem: "service",
    });
    const production = { ...deps, env: { isProduction: true } };
    for (const url of ["http://billing.example.com/events", "https://localhost/events"]) {
      expect(await addWebhook(production, adminId, input({ url }))).toEqual({
        kind: "problem",
        problem: "url",
      });
    }
    expect(sent).toEqual([]);

    await addWebhook(deps, adminId, input());
    expect(await addWebhook(deps, adminId, input())).toEqual({
      kind: "problem",
      problem: "duplicate",
    });
  });

  it("turns every webhook on and off at once", async () => {
    expect(await h.webhookSettings.get()).toBe(false);
    await setWebhooksOn(deps, adminId, true);
    expect(await h.webhookSettings.get()).toBe(true);
    expect(kick).toHaveBeenCalledTimes(1);
    await setWebhooksOn(deps, adminId, false);
    expect(await h.webhookSettings.get()).toBe(false);
    expect((await webhooksScreenData(h.database)).enabled).toBe(false);
  });

  it("edits, turns off, tests and deletes a webhook, and says when it's gone", async () => {
    const added = await addWebhook(deps, adminId, input());
    if (added.kind !== "added") throw new Error("not added");
    const { id } = added;

    expect(
      await editWebhook(deps, id, {
        events: ["user.disabled"],
        includePersonalData: true,
        organizationIds: [],
      }),
    ).toEqual({ kind: "saved" });
    expect(await setWebhookEnabled(deps, id, false)).toEqual({ kind: "disabled" });
    expect((await webhookPageData(h.database, id, 1))?.webhook).toMatchObject({
      events: ["user.disabled"],
      includePersonalData: true,
      enabled: false,
    });

    answers = [{ kind: "answered", status: 401 }];
    expect(await sendTestEvent(deps, id)).toEqual({
      kind: "answered",
      ok: false,
      status: 401,
      problem: "refused",
    });
    expect(await sendTestEvent(deps, id)).toEqual({ kind: "answered", ok: true, status: 204 });

    expect(await removeWebhook(deps, id)).toEqual({ kind: "deleted" });
    expect(await removeWebhook(deps, id)).toEqual({ kind: "not-found" });
    expect(
      await editWebhook(deps, id, {
        events: ["user.created"],
        includePersonalData: false,
        organizationIds: [],
      }),
    ).toEqual({ kind: "not-found" });
    expect(await setWebhookEnabled(deps, id, true)).toEqual({ kind: "not-found" });
    expect(await sendTestEvent(deps, id)).toEqual({ kind: "not-found" });
    expect(await webhookPageData(h.database, id, 1)).toBe(undefined);
  });

  it("limits a webhook to organizations that exist, and keeps one deleted since", async () => {
    const { rows } = await h.sql(
      "insert into organizations (name) values ('Acme'), ('Globex') returning id",
    );
    const [acme, globex] = (rows as { id: string }[]).map((row) => row.id);
    if (!acme || !globex) throw new Error("no organizations");

    expect(
      await addWebhook(deps, adminId, input({ organizationIds: [crypto.randomUUID()] })),
    ).toEqual({ kind: "problem", problem: "organization" });
    const added = await addWebhook(deps, adminId, input({ organizationIds: [acme, globex] }));
    if (added.kind !== "added") throw new Error("not added");
    const page = await webhookPageData(h.database, added.id, 1);
    expect(page?.webhook.organizationIds.sort()).toEqual([acme, globex].sort());
    expect(page?.organizations.map((organization) => organization.name)).toEqual([
      "Acme",
      "Globex",
    ]);

    // Globex is deleted: its id stays chosen, so the webhook never widens to every account.
    await h.sql("delete from organizations where id = $1", [globex]);
    const edit = { events: ["user.created" as const], includePersonalData: false };
    expect(await editWebhook(deps, added.id, { ...edit, organizationIds: [acme, globex] })).toEqual(
      {
        kind: "saved",
      },
    );
    expect(
      await editWebhook(deps, added.id, { ...edit, organizationIds: [crypto.randomUUID()] }),
    ).toEqual({ kind: "organization" });
  });

  it("sends no test event to a webhook whose service is off", async () => {
    const added = await addWebhook(deps, adminId, input());
    if (added.kind !== "added") throw new Error("not added");
    await h.sql("update oauth_clients set disabled = true where client_id = 'billing'");
    sent = [];
    expect(await sendTestEvent(deps, added.id)).toEqual({ kind: "service-disabled" });
    expect(sent).toEqual([]);
  });

  it("shows each delivery's state, and sends a failed one again", async () => {
    const added = await addWebhook(deps, adminId, input());
    if (added.kind !== "added") throw new Error("not added");
    const { id } = added;
    await queueWebhookDeliveries(h.database, [
      { webhookId: id, jti: crypto.randomUUID(), eventType: "user.created", payload: {} },
    ]);
    const [claimed] = await claimWebhookDeliveries(h.database, {
      now: new Date(Date.now() + 1000),
      claimMs: 60_000,
      limit: 10,
      perWebhook: 4,
    });
    if (!claimed) throw new Error("not claimed");
    await endWebhookDelivery(h.database, claimed.id, "failed", {
      status: 503,
      problem: "rejected",
    });

    const page = await webhookPageData(h.database, id, 1);
    expect(page?.webhook.failing).toBe(true);
    expect(page?.deliveries).toEqual([
      expect.objectContaining({ status: "failed", attempts: 1, lastStatus: 503 }),
    ]);
    expect(page).toMatchObject({ page: 1, pageCount: 1, total: 1, sending: false });

    expect(await resendDelivery(deps, crypto.randomUUID(), claimed.id)).toEqual({
      kind: "not-found",
    });
    expect(kick).not.toHaveBeenCalled();
    expect(await resendDelivery(deps, id, claimed.id)).toEqual({ kind: "queued" });
    expect(kick).toHaveBeenCalledTimes(1);
    expect((await webhookPageData(h.database, id, 1))?.deliveries).toEqual([
      expect.objectContaining({ status: "pending", attempts: 0, lastStatus: null }),
    ]);
  });

  it("takes a page past the end back to the last one", async () => {
    const added = await addWebhook(deps, adminId, input());
    if (added.kind !== "added") throw new Error("not added");
    expect(await webhookPageData(h.database, added.id, 7)).toMatchObject({
      page: 1,
      pageCount: 1,
      total: 0,
    });
  });
});
