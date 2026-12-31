import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { oauthClients } from "../schema/oauth-clients";
import { organizationDomains, organizations } from "../schema/organizations";
import { users } from "../schema/users";
import { webhookDeliveries, webhooks } from "../schema/webhooks";
import { createTestDb } from "../testing/pglite";
import { organizationChoices } from "./organizations";
import {
  claimDisableLapses,
  claimWebhookDeliveries,
  claimWebhookFailureNotice,
  countWebhookDeliveries,
  countWebhooks,
  createWebhook,
  deleteWebhook,
  deleteWebhookDeliveriesBefore,
  endWebhookDelivery,
  getWebhook,
  getWebhookSettings,
  listWebhookDeliveries,
  listWebhooks,
  markWebhookDelivered,
  queueWebhookDeliveries,
  resendWebhookDelivery,
  retryWebhookDelivery,
  saveWebhookSettings,
  updateWebhook,
  verifiedOrganizationDomains,
  webhookExists,
  webhookPerson,
  webhookTargets,
} from "./webhooks";

type TestDb = Awaited<ReturnType<typeof createTestDb>>;

const T0 = new Date("2026-12-29T10:00:00Z");
const at = (ms: number) => new Date(T0.getTime() + ms);
const CLAIM = { claimMs: 60_000, limit: 50, perWebhook: 4 };

describe("webhooks", () => {
  let db: TestDb;
  let adminId: string;

  async function service(clientId: string, disabled = false) {
    await db
      .insert(oauthClients)
      .values({ clientId, name: `Service ${clientId}`, redirectUris: [], disabled });
  }

  async function webhook(clientId: string, events: string[], overrides = {}) {
    return createWebhook(db, {
      clientId,
      url: `https://${clientId}.example.com/events`,
      events,
      includePersonalData: false,
      createdBy: adminId,
      ...overrides,
    });
  }

  async function queue(webhookId: string, count: number, now = T0) {
    await queueWebhookDeliveries(
      db,
      Array.from({ length: count }, (_, index) => ({
        webhookId,
        jti: crypto.randomUUID(),
        eventType: "user.created",
        payload: { user_id: `u${index}` },
      })),
      now,
    );
  }

  beforeEach(async () => {
    db = await createTestDb();
    const [admin] = await db
      .insert(users)
      .values({ name: "Ada Admin", email: "ada@example.com", role: "admin", emailVerified: true })
      .returning({ id: users.id });
    if (!admin) throw new Error("no admin");
    adminId = admin.id;
  });

  it("is off until an admin turns it on", async () => {
    expect(await getWebhookSettings(db)).toEqual({ enabled: false });
    await saveWebhookSettings(db, { enabled: true, updatedBy: adminId });
    expect(await getWebhookSettings(db)).toEqual({ enabled: true });
    await saveWebhookSettings(db, { enabled: false, updatedBy: adminId });
    expect(await getWebhookSettings(db)).toEqual({ enabled: false });
  });

  it("sends an event only to webhooks that want it, are on, and whose service is on", async () => {
    await service("billing");
    await service("crm");
    await service("old", true);
    const wanted = await webhook("billing", ["user.created", "user.deleted"], {
      includePersonalData: true,
    });
    await webhook("crm", ["client.created"]);
    await webhook("old", ["user.created"]);
    const off = await webhook("crm", ["user.created"]);
    await db.update(webhooks).set({ enabled: false }).where(eq(webhooks.id, off));

    expect(await webhookTargets(db, "user.created")).toEqual([
      { id: wanted, includePersonalData: true, organizationIds: [] },
    ]);
  });

  it("gives the person's email, its verification and name", async () => {
    expect(await webhookPerson(db, adminId)).toEqual({
      email: "ada@example.com",
      emailVerified: true,
      name: "Ada Admin",
      role: "admin",
    });
    expect(await webhookPerson(db, crypto.randomUUID())).toBeUndefined();
  });

  it("claims what's due, four at a time per webhook, and never one already claimed", async () => {
    await service("billing");
    const id = await webhook("billing", ["user.created"]);
    await queue(id, 6);
    await queueWebhookDeliveries(
      db,
      [{ webhookId: id, jti: crypto.randomUUID(), eventType: "user.created", payload: {} }],
      at(60_000),
    );

    const first = await claimWebhookDeliveries(db, { ...CLAIM, now: T0 });
    expect(first).toHaveLength(4);
    expect(first[0]).toMatchObject({
      webhookId: id,
      url: "https://billing.example.com/events",
      clientId: "billing",
      eventType: "user.created",
      attempts: 1,
    });
    // The four being sent fill the webhook's slots.
    expect(await claimWebhookDeliveries(db, { ...CLAIM, now: at(1000) })).toEqual([]);

    const [done] = first;
    if (!done) throw new Error("nothing claimed");
    await markWebhookDelivered(db, done, 202, at(2000));
    expect(await claimWebhookDeliveries(db, { ...CLAIM, now: at(2000) })).toHaveLength(1);
  });

  it("makes a delivery due again when its claim runs out", async () => {
    await service("billing");
    const id = await webhook("billing", ["user.created"]);
    await queue(id, 1);
    const [claimed] = await claimWebhookDeliveries(db, { ...CLAIM, now: T0 });
    expect(await claimWebhookDeliveries(db, { ...CLAIM, now: at(59_000) })).toEqual([]);
    const [again] = await claimWebhookDeliveries(db, { ...CLAIM, now: at(61_000) });
    expect(again).toMatchObject({ id: claimed?.id, jti: claimed?.jti, attempts: 2 });
  });

  it("holds deliveries for a webhook or a service that's off", async () => {
    await service("billing");
    const id = await webhook("billing", ["user.created"]);
    await queue(id, 1);
    await db.update(webhooks).set({ enabled: false }).where(eq(webhooks.id, id));
    expect(await claimWebhookDeliveries(db, { ...CLAIM, now: T0 })).toEqual([]);
    await db.update(webhooks).set({ enabled: true }).where(eq(webhooks.id, id));
    await db
      .update(oauthClients)
      .set({ disabled: true })
      .where(eq(oauthClients.clientId, "billing"));
    expect(await claimWebhookDeliveries(db, { ...CLAIM, now: T0 })).toEqual([]);
  });

  it("marks a delivery delivered, retries one later, and ends one", async () => {
    await service("billing");
    const id = await webhook("billing", ["user.created"]);
    await queue(id, 3);
    const [delivered, retried, ended] = await claimWebhookDeliveries(db, { ...CLAIM, now: T0 });
    if (!delivered || !retried || !ended) throw new Error("not claimed");

    await markWebhookDelivered(db, delivered, 202, at(1000));
    await retryWebhookDelivery(
      db,
      retried.id,
      { status: 503, problem: "rejected" },
      at(15 * 60_000),
    );
    await endWebhookDelivery(db, ended.id, "refused", { status: 400, problem: "refused" });

    const rows = await db.select().from(webhookDeliveries);
    const row = (deliveryId: string) => rows.find((each) => each.id === deliveryId);
    expect(row(delivered.id)).toMatchObject({
      status: "delivered",
      lastStatus: 202,
      deliveredAt: at(1000),
      nextAttemptAt: null,
    });
    expect(row(retried.id)).toMatchObject({
      status: "pending",
      lastStatus: 503,
      lastProblem: "rejected",
      nextAttemptAt: at(15 * 60_000),
      claimedUntil: null,
    });
    expect(row(ended.id)).toMatchObject({ status: "refused", lastProblem: "refused" });
    const [hook] = await db.select().from(webhooks);
    expect(hook?.lastDeliveredAt).toEqual(at(1000));

    expect(await claimWebhookDeliveries(db, { ...CLAIM, now: at(14 * 60_000) })).toEqual([]);
    expect(await claimWebhookDeliveries(db, { ...CLAIM, now: at(15 * 60_000) })).toHaveLength(1);
  });

  it("lets the admins be told of a failing webhook once an hour", async () => {
    await service("billing");
    const id = await webhook("billing", ["user.created"]);
    const quiet = { quietMs: 60 * 60_000 };
    expect(await claimWebhookFailureNotice(db, id, { ...quiet, now: T0 })).toEqual({
      url: "https://billing.example.com/events",
      clientId: "billing",
      clientName: "Service billing",
    });
    expect(await claimWebhookFailureNotice(db, id, { ...quiet, now: at(59 * 60_000) })).toBe(
      undefined,
    );
    expect(
      await claimWebhookFailureNotice(db, id, { ...quiet, now: at(61 * 60_000) }),
    ).toBeTruthy();
  });

  it("deletes deliveries made before the cutoff", async () => {
    await service("billing");
    const id = await webhook("billing", ["user.created"]);
    await queue(id, 3);
    await db.update(webhookDeliveries).set({ createdAt: at(-31 * 24 * 60 * 60_000) });
    await queue(id, 1);
    expect(await deleteWebhookDeliveriesBefore(db, at(-30 * 24 * 60 * 60_000), 2)).toBe(2);
    expect(await deleteWebhookDeliveriesBefore(db, at(-30 * 24 * 60 * 60_000), 2)).toBe(1);
    expect(await db.select().from(webhookDeliveries)).toHaveLength(1);
  });

  it("goes with its service", async () => {
    await service("billing");
    const id = await webhook("billing", ["user.created"]);
    await queue(id, 1);
    await db.delete(oauthClients).where(eq(oauthClients.clientId, "billing"));
    expect(await db.select().from(webhooks)).toEqual([]);
    expect(await db.select().from(webhookDeliveries)).toEqual([]);
  });

  it("lists webhooks with their service, newest first, and says which are failing", async () => {
    await service("billing");
    await service("crm");
    const quiet = await webhook("billing", ["user.created"]);
    const loud = await webhook("crm", ["user.deleted"], { url: "https://crm.example.com/hooks" });
    await db
      .update(webhooks)
      .set({ createdAt: at(-1000) })
      .where(eq(webhooks.id, quiet));
    await queue(loud, 1);
    const [claimed] = await claimWebhookDeliveries(db, { ...CLAIM, now: T0 });
    if (!claimed) throw new Error("not claimed");
    await endWebhookDelivery(db, claimed.id, "failed", { status: 503, problem: "rejected" });
    const crmDisabled = (disabled: boolean) =>
      db.update(oauthClients).set({ disabled }).where(eq(oauthClients.clientId, "crm"));
    await crmDisabled(true);

    expect(
      (await listWebhooks(db)).map(({ id, clientName, clientDisabled, failing }) => ({
        id,
        clientName,
        clientDisabled,
        failing,
      })),
    ).toEqual([
      { id: loud, clientName: "Service crm", clientDisabled: true, failing: true },
      { id: quiet, clientName: "Service billing", clientDisabled: false, failing: false },
    ]);
    expect(await countWebhooks(db)).toBe(2);
    expect(await webhookExists(db, "crm", "https://crm.example.com/hooks")).toBe(true);
    expect(await webhookExists(db, "billing", "https://crm.example.com/hooks")).toBe(false);

    await crmDisabled(false);
    await queue(loud, 1, at(1000));
    const [next] = await claimWebhookDeliveries(db, { ...CLAIM, now: at(1000) });
    if (!next) throw new Error("not claimed");
    await markWebhookDelivered(db, next, 204, at(2000));
    expect((await getWebhook(db, loud))?.failing).toBe(false);
  });

  it("changes, turns off and deletes a webhook", async () => {
    await service("billing");
    const id = await webhook("billing", ["user.created"]);
    expect(
      await updateWebhook(db, id, { events: ["user.deleted"], includePersonalData: true }),
    ).toBe(true);
    expect(await updateWebhook(db, id, { enabled: false })).toBe(true);
    expect(await getWebhook(db, id)).toMatchObject({
      events: ["user.deleted"],
      includePersonalData: true,
      enabled: false,
    });
    expect(await deleteWebhook(db, id)).toBe(true);
    expect(await deleteWebhook(db, id)).toBe(false);
    expect(await updateWebhook(db, id, { enabled: true })).toBe(false);
    expect(await getWebhook(db, id)).toBe(undefined);
  });

  it("pages a webhook's deliveries, and sends one again from its first attempt", async () => {
    await service("billing");
    await service("crm");
    const id = await webhook("billing", ["user.created"]);
    const other = await webhook("crm", ["user.created"]);
    await queue(id, 3);
    expect(await countWebhookDeliveries(db, id)).toBe(3);
    expect(await listWebhookDeliveries(db, id, { limit: 2, offset: 0 })).toHaveLength(2);
    expect(await listWebhookDeliveries(db, id, { limit: 2, offset: 2 })).toHaveLength(1);

    const [first] = await claimWebhookDeliveries(db, { ...CLAIM, now: T0 });
    if (!first) throw new Error("not claimed");
    expect(await resendWebhookDelivery(db, first, at(1000))).toBe(false);
    await endWebhookDelivery(db, first.id, "failed", { status: 503, problem: "rejected" });
    expect(await resendWebhookDelivery(db, { webhookId: other, id: first.id }, at(1000))).toBe(
      false,
    );
    expect(await resendWebhookDelivery(db, first, at(1000))).toBe(true);
    const [row] = await db
      .select()
      .from(webhookDeliveries)
      .where(eq(webhookDeliveries.id, first.id));
    expect(row).toMatchObject({
      status: "pending",
      attempts: 0,
      nextAttemptAt: at(1000),
      lastStatus: null,
      jti: first.jti,
    });
  });

  it("takes personal data out of the deliveries still waiting when it's turned off", async () => {
    await service("billing");
    const id = await webhook("billing", ["user.created"], { includePersonalData: true });
    await queueWebhookDeliveries(
      db,
      ["waiting", "sent"].map((user) => ({
        webhookId: id,
        jti: crypto.randomUUID(),
        eventType: "user.created",
        payload: { user_id: user, email: "ada@example.com", email_verified: true, name: "Ada" },
      })),
      T0,
    );
    const [sent] = await db
      .select({ id: webhookDeliveries.id })
      .from(webhookDeliveries)
      .where(eq(sql`${webhookDeliveries.payload}->>'user_id'`, "sent"));
    if (!sent) throw new Error("no delivery");
    await markWebhookDelivered(db, { id: sent.id, webhookId: id }, 202, T0);

    expect(await updateWebhook(db, id, { includePersonalData: false })).toBe(true);
    const payloads = await db
      .select({ payload: webhookDeliveries.payload, status: webhookDeliveries.status })
      .from(webhookDeliveries)
      .where(eq(webhookDeliveries.webhookId, id));
    expect(payloads.find((row) => row.status === "pending")?.payload).toEqual({
      user_id: "waiting",
    });
    // What was delivered already stays as it was sent.
    expect(payloads.find((row) => row.status === "delivered")?.payload).toMatchObject({
      email: "ada@example.com",
    });
  });

  it("keeps a webhook's organizations, and finds their verified domains", async () => {
    const [acme, globex] = await db
      .insert(organizations)
      .values([{ name: "Acme" }, { name: "Globex" }])
      .returning({ id: organizations.id });
    if (!acme || !globex) throw new Error("no organizations");
    await db.insert(organizationDomains).values([
      { organizationId: acme.id, domain: "acme.com", verifiedAt: T0 },
      { organizationId: acme.id, domain: "acme.dev" },
      { organizationId: globex.id, domain: "globex.com", verifiedAt: T0 },
    ]);
    await service("billing");
    const id = await webhook("billing", ["user.created"], { organizationIds: [acme.id] });

    expect((await webhookTargets(db, "user.created"))[0]?.organizationIds).toEqual([acme.id]);
    expect(await verifiedOrganizationDomains(db, [acme.id])).toEqual([
      { organizationId: acme.id, domain: "acme.com" },
    ]);
    expect(await verifiedOrganizationDomains(db, [])).toEqual([]);
    expect((await organizationChoices(db)).map((choice) => choice.name)).toEqual([
      "Acme",
      "Globex",
    ]);

    await updateWebhook(db, id, { organizationIds: [] });
    expect((await getWebhook(db, id))?.organizationIds).toEqual([]);
  });

  it("claims each timed disable's end once, when it has passed", async () => {
    const ends = at(-60_000);
    const [ada, grace, alan] = await db
      .insert(users)
      .values([
        { name: "Ada", email: "a@example.com", banned: true, banExpires: ends },
        { name: "Grace", email: "g@example.com", banned: true, banExpires: at(60_000) },
        { name: "Alan", email: "l@example.com", banned: true },
      ])
      .returning({ id: users.id });
    if (!ada || !grace || !alan) throw new Error("no users");

    expect(await claimDisableLapses(db, T0)).toEqual([{ userId: ada.id, endsAt: ends }]);
    // Claimed already, by this replica or another.
    expect(await claimDisableLapses(db, T0)).toEqual([]);
    // Grace's end comes later; Alan's disable has none.
    expect(await claimDisableLapses(db, at(120_000))).toEqual([
      { userId: grace.id, endsAt: at(60_000) },
    ]);
    // Disabled again with another end: that end is announced too.
    await db
      .update(users)
      .set({ banExpires: at(90_000) })
      .where(eq(users.id, ada.id));
    expect(await claimDisableLapses(db, at(120_000))).toEqual([
      { userId: ada.id, endsAt: at(90_000) },
    ]);
  });

  it("never lets ends announced already crowd out one that isn't", async () => {
    // Better Auth keeps an ended disable until the next sign-in, so announced ends pile up.
    const [early, late] = await db
      .insert(users)
      .values([
        { name: "Early", email: "e@example.com", banned: true, banExpires: at(-120_000) },
        { name: "Late", email: "l@example.com", banned: true, banExpires: at(-60_000) },
      ])
      .returning({ id: users.id });
    if (!early || !late) throw new Error("no users");
    expect(await claimDisableLapses(db, T0, 1)).toEqual([
      { userId: early.id, endsAt: at(-120_000) },
    ]);
    expect(await claimDisableLapses(db, T0, 1)).toEqual([{ userId: late.id, endsAt: at(-60_000) }]);
  });
});
