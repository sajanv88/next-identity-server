import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { adminActions } from "../schema/admin-actions";
import { managementRequests } from "../schema/management-requests";
import { oauthClients } from "../schema/oauth-clients";
import { users } from "../schema/users";
import { createTestDb } from "../testing/pglite";
import { latestAdminAction, recordAdminAction } from "./admin-actions";
import {
  countClientManagementRequests,
  countManagementRequests,
  countPendingManagementRequests,
  createManagementRequest,
  decideManagementRequest,
  expireManagementRequests,
  failManagementRequest,
  filedRecently,
  getManagementRequest,
  listClientManagementRequests,
  listManagementRequests,
} from "./management-requests";
import { activeAdminEmails } from "./users";

type TestDb = Awaited<ReturnType<typeof createTestDb>>;

const now = new Date("2026-12-04T12:00:00Z");
const hour = 60 * 60 * 1000;
const inAWeek = new Date(now.getTime() + 7 * 24 * hour);

describe("management requests", () => {
  let db: TestDb;
  let admin = "";
  let ada = "";
  let bob = "";

  beforeEach(async () => {
    db = await createTestDb();
    const [a, b, c] = await db
      .insert(users)
      .values([
        { email: "admin@example.com", name: "The Admin", role: "admin" },
        { email: "ada@example.com", name: "Ada" },
        { email: "bob@example.com", name: "Bob" },
      ])
      .returning({ id: users.id });
    admin = a?.id ?? "";
    ada = b?.id ?? "";
    bob = c?.id ?? "";
    await db.insert(oauthClients).values({
      clientId: "platform",
      name: "Platform",
      clientSecret: "hashed",
      tokenEndpointAuthMethod: "client_secret_basic",
      redirectUris: [],
    });
  });

  const ask = (targetUserId: string, at = now, expiresAt = inAWeek) =>
    createManagementRequest(
      db,
      { action: "user.disable", targetUserId, clientId: "platform", expiresAt, reason: "fraud" },
      at,
    );

  it("files one pending request per service, action and account", async () => {
    const first = await ask(ada);
    const again = await ask(ada);
    expect(first.created).toBe(true);
    expect(again).toEqual({ request: first.request, created: false });
    expect((await ask(bob)).created).toBe(true);
    expect(await countPendingManagementRequests(db, {}, now)).toBe(2);
    expect(await countPendingManagementRequests(db, { targetUserId: ada }, now)).toBe(1);
    expect(await countPendingManagementRequests(db, { clientId: "other" }, now)).toBe(0);
  });

  it("names the account, the service and the deciding admin", async () => {
    const { request } = await ask(ada);
    const decided = await decideManagementRequest(
      db,
      { id: request.id, decision: "denied", adminId: admin, note: "Talk to me first" },
      now,
    );
    expect(decided).toMatchObject({ status: "denied", note: "Talk to me first" });
    expect(await getManagementRequest(db, request.id, now)).toMatchObject({
      status: "denied",
      targetName: "Ada",
      targetEmail: "ada@example.com",
      clientName: "Platform",
      clientExists: true,
      clientDisabled: false,
      decidedByName: "The Admin",
      reason: "fraud",
    });
  });

  it("decides a request once, and never one whose time is up", async () => {
    const { request } = await ask(ada);
    const decide = () =>
      decideManagementRequest(db, { id: request.id, decision: "approved", adminId: admin }, now);
    const results = await Promise.all([decide(), decide()]);
    expect(results.filter(Boolean)).toHaveLength(1);

    const late = await ask(bob, now, new Date(now.getTime() + hour));
    const later = new Date(now.getTime() + 2 * hour);
    expect(
      await decideManagementRequest(
        db,
        { id: late.request.id, decision: "approved", adminId: admin },
        later,
      ),
    ).toBeUndefined();
    expect((await getManagementRequest(db, late.request.id, later))?.status).toBe("expired");
  });

  it("lists the waiting ones oldest first, and the decided ones apart", async () => {
    const older = await ask(ada, new Date(now.getTime() - 2 * hour));
    const newer = await ask(bob, new Date(now.getTime() - hour));
    const pending = await listManagementRequests(db, { view: "pending", limit: 10 }, now);
    expect(pending.map((r) => r.id)).toEqual([older.request.id, newer.request.id]);

    await decideManagementRequest(
      db,
      { id: newer.request.id, decision: "approved", adminId: admin },
      now,
    );
    await failManagementRequest(db, newer.request.id, "admin-account");
    expect(await countManagementRequests(db, { view: "pending" }, now)).toBe(1);
    const decided = await listManagementRequests(db, { view: "decided", limit: 10 }, now);
    expect(decided.map((r) => [r.status, r.problem])).toEqual([["failed", "admin-account"]]);
    expect(await countManagementRequests(db, { view: "decided", targetUserId: ada }, now)).toBe(0);
  });

  it("lets a service ask again once its earlier request expired", async () => {
    const first = await ask(ada, now, new Date(now.getTime() + hour));
    const later = new Date(now.getTime() + 2 * hour);
    const second = await ask(ada, later, new Date(later.getTime() + hour));
    expect(second.created).toBe(true);
    expect(second.request.id).not.toBe(first.request.id);
    expect(await expireManagementRequests(db, later)).toBe(0);
    expect((await getManagementRequest(db, first.request.id, later))?.status).toBe("expired");
  });

  it("goes with the account", async () => {
    const { request } = await ask(ada);
    await db.delete(users).where(eq(users.id, ada));
    expect(await getManagementRequest(db, request.id, now)).toBeUndefined();
  });

  it("finds who last did an action to an account", async () => {
    expect(await latestAdminAction(db, ada, "user.disable")).toBeUndefined();
    await recordAdminAction(db, {
      action: "user.disable",
      targetUserId: ada,
      actor: { userId: admin },
    });
    // A minute apart: two rows in the same millisecond would have no "latest".
    await db
      .update(adminActions)
      .set({ createdAt: new Date(Date.now() - 60_000) })
      .where(eq(adminActions.targetUserId, ada));
    await recordAdminAction(db, {
      action: "user.disable",
      targetUserId: ada,
      actor: { userId: admin, clientId: "platform" },
    });
    expect(await latestAdminAction(db, ada, "user.disable")).toMatchObject({
      actorUserId: admin,
      actorClientId: "platform",
    });
  });

  it("tells whether a service filed anything else lately", async () => {
    const earlier = await ask(ada);
    const latest = await ask(bob);
    await db
      .update(managementRequests)
      .set({ createdAt: new Date(now.getTime() - 2 * hour) })
      .where(eq(managementRequests.id, earlier.request.id));
    const since = new Date(now.getTime() - hour);
    expect(
      await filedRecently(db, { clientId: "platform", since, exceptId: latest.request.id }),
    ).toBe(false);
    expect(
      await filedRecently(db, {
        clientId: "platform",
        since: new Date(now.getTime() - 3 * hour),
        exceptId: latest.request.id,
      }),
    ).toBe(true);
    expect(
      await filedRecently(db, { clientId: "other", since, exceptId: earlier.request.id }),
    ).toBe(false);
  });

  it("emails only the admins who can sign in", async () => {
    await db.insert(users).values([
      {
        email: "off@example.com",
        name: "Disabled admin",
        role: "admin",
        emailVerified: true,
        banned: true,
      },
      {
        email: "back@example.com",
        name: "Admin back again",
        role: "admin",
        emailVerified: true,
        banned: true,
        banExpires: new Date(now.getTime() - hour),
      },
      { email: "new@example.com", name: "Unconfirmed admin", role: "admin", emailVerified: false },
    ]);
    await db.update(users).set({ emailVerified: true }).where(eq(users.id, admin));
    expect((await activeAdminEmails(db, now)).sort()).toEqual([
      "admin@example.com",
      "back@example.com",
    ]);
  });

  it("lists a service's own requests, by status, account and when they settled", async () => {
    const first = await ask(ada);
    const second = await ask(bob);
    await db.insert(oauthClients).values({
      clientId: "other",
      name: "Other",
      clientSecret: "hashed",
      tokenEndpointAuthMethod: "client_secret_basic",
      redirectUris: [],
    });
    await createManagementRequest(
      db,
      { action: "user.sign_out", targetUserId: ada, clientId: "other", expiresAt: inAWeek },
      now,
    );
    const decidedAt = new Date(now.getTime() + hour);
    await decideManagementRequest(
      db,
      { id: first.request.id, decision: "denied", adminId: admin },
      decidedAt,
    );

    const mine = { clientId: "platform" };
    const list = (filter = {}) =>
      listClientManagementRequests(db, { ...mine, ...filter, limit: 10 }, decidedAt);
    expect((await list()).map((r) => r.id).sort()).toEqual(
      [first.request.id, second.request.id].sort(),
    );
    expect((await list({ status: "pending" })).map((r) => r.id)).toEqual([second.request.id]);
    expect((await list({ targetUserId: ada })).map((r) => r.id)).toEqual([first.request.id]);
    expect((await list({ settledSince: now })).map((r) => r.id)).toEqual([first.request.id]);
    expect(await list({ settledSince: new Date(decidedAt.getTime() + 1) })).toEqual([]);
    expect(await countClientManagementRequests(db, mine, decidedAt)).toBe(2);

    // An expired one reads as expired, and counts as settled when it ran out.
    const later = new Date(inAWeek.getTime() + hour);
    expect((await list({ status: "expired" })).length).toBe(0);
    expect(
      (
        await listClientManagementRequests(db, { ...mine, status: "expired", limit: 10 }, later)
      ).map((r) => r.id),
    ).toEqual([second.request.id]);
  });
});
