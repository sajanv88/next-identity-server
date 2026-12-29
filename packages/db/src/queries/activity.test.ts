import { beforeAll, describe, expect, it } from "vitest";
import { activityEvents } from "../schema/activity-events";
import { oauthAccessTokens } from "../schema/oauth-access-tokens";
import { oauthClients } from "../schema/oauth-clients";
import { users } from "../schema/users";
import { createTestDb } from "../testing/pglite";
import { countActivity, deleteActivityBefore, listActivity, recordActivity } from "./activity";
import { storedAccessToken } from "./oauth-tokens";

type TestDb = Awaited<ReturnType<typeof createTestDb>>;

describe("activity", () => {
  let db: TestDb;
  const id: Record<string, string> = {};
  const at = (day: number) => new Date(`2026-12-${String(day).padStart(2, "0")}T09:00:00Z`);

  beforeAll(async () => {
    db = await createTestDb();
    const people = await db
      .insert(users)
      .values(["ada", "bob"].map((name) => ({ email: `${name}@example.com`, name })))
      .returning({ id: users.id, name: users.name });
    for (const person of people) id[person.name] = person.id;
    await db
      .insert(oauthClients)
      .values([{ clientId: "claude", name: "Claude Code", redirectUris: [] }]);
    await recordActivity(db, [
      { type: "sign_in", userId: id.ada, outcome: "ok", detail: "pwd", ip: "203.0.113.10" },
      {
        type: "token_issued",
        userId: id.ada,
        clientId: "claude",
        resources: ["https://mcp.example.com/mcp"],
        scopes: ["mcp:tools"],
        outcome: "ok",
        detail: "authorization_code",
      },
      { type: "token_refused", clientId: "claude", outcome: "invalid_target" },
      { type: "sign_in", userId: id.bob, outcome: "ok" },
      { type: "token_issued", userId: id.bob, clientId: "gone", outcome: "ok" },
    ]);
    const rows = await db.select({ id: activityEvents.id }).from(activityEvents);
    // Spread over days, in the order they were recorded.
    for (const [index, row] of rows.entries()) {
      await db.$client.query("update activity_events set at = $1 where id = $2", [
        at(index + 1),
        row.id,
      ]);
    }
  });

  it("lists newest first, with the person's and the app's names", async () => {
    const rows = await listActivity(db, {}, { limit: 10 });
    expect(rows.map((row) => row.type)).toEqual([
      "token_issued",
      "sign_in",
      "token_refused",
      "token_issued",
      "sign_in",
    ]);
    expect(rows[3]).toMatchObject({
      userName: "ada",
      userEmail: "ada@example.com",
      clientName: "Claude Code",
      resources: ["https://mcp.example.com/mcp"],
      scopes: ["mcp:tools"],
    });
    // A client that's gone keeps its id, without a name.
    expect(rows[0]).toMatchObject({ clientId: "gone", clientName: null });
    expect(await countActivity(db, {})).toBe(5);
  });

  it("filters by type, person, app, outcome and time", async () => {
    const types = async (filter: Parameters<typeof listActivity>[1]) =>
      (await listActivity(db, filter, { limit: 10 })).map((row) => `${row.type}:${row.outcome}`);
    expect(await types({ types: ["sign_in"] })).toEqual(["sign_in:ok", "sign_in:ok"]);
    expect(await types({ userId: id.ada })).toEqual(["token_issued:ok", "sign_in:ok"]);
    expect(await types({ clientId: "claude" })).toEqual([
      "token_refused:invalid_target",
      "token_issued:ok",
    ]);
    expect(await types({ outcome: "refused" })).toEqual(["token_refused:invalid_target"]);
    expect(await types({ from: at(2), to: at(4) })).toEqual([
      "token_refused:invalid_target",
      "token_issued:ok",
    ]);
    // Not an id: nothing, rather than an error.
    expect(await types({ userId: "ada@example.com" })).toEqual([]);
    expect(await countActivity(db, { userId: id.bob })).toBe(2);
  });

  it("pages", async () => {
    const page = await listActivity(db, {}, { limit: 2, offset: 2 });
    expect(page.map((row) => row.type)).toEqual(["token_refused", "token_issued"]);
  });

  it("keeps what a refused request sent short and few", async () => {
    const fresh = await createTestDb();
    await recordActivity(fresh, [
      {
        type: "token_refused",
        clientId: "c".repeat(5000),
        scopes: Array.from({ length: 50 }, (_, index) => `scope-${index}`),
        resources: ["x".repeat(2000)],
        outcome: "invalid_scope",
        userId: "not-an-id",
        userAgent: "u".repeat(1000),
      },
    ]);
    const [row] = await listActivity(fresh, {}, { limit: 1 });
    expect(row?.clientId).toHaveLength(2048);
    expect(row?.scopes).toHaveLength(11);
    expect(row?.scopes.at(-1)).toBe("(40 more)");
    expect(row?.resources[0]).toHaveLength(256);
    expect(row?.userId).toBeNull();
    expect(row?.userAgent).toHaveLength(256);
  });

  it("keeps what the server granted whole", async () => {
    const fresh = await createTestDb();
    const scopes = Array.from({ length: 30 }, (_, index) => `api:scope-${index}`);
    await recordActivity(fresh, [
      { type: "token_issued", scopes, resources: ["https://api.example.com/v1"], outcome: "ok" },
    ]);
    const [row] = await listActivity(fresh, {}, { limit: 1 });
    expect(row?.scopes).toEqual(scopes);
  });

  it("keeps an event whose fields hold control characters, without them", async () => {
    const fresh = await createTestDb();
    await recordActivity(fresh, [
      {
        type: "token_refused",
        clientId: "app\u0000id",
        scopes: ["read\u0000", "\u0000"],
        resources: ["https://api\u0000.example.com"],
        outcome: "invalid_scope\u0000",
        detail: "refresh\u001ftoken",
      },
    ]);
    const [row] = await listActivity(fresh, {}, { limit: 1 });
    expect(row).toMatchObject({
      clientId: "appid",
      scopes: ["read"],
      resources: ["https://api.example.com"],
      outcome: "invalid_scope",
      detail: "refreshtoken",
    });
  });

  it("names the person a switch came from", async () => {
    const fresh = await createTestDb();
    const [ada, bob] = await fresh
      .insert(users)
      .values(["ada", "bob"].map((name) => ({ email: `${name}@example.com`, name })))
      .returning({ id: users.id });
    await recordActivity(fresh, [
      { type: "account_switched", userId: bob?.id, previousUserId: ada?.id, outcome: "ok" },
      { type: "account_switched", userId: bob?.id, previousUserId: "not-a-uuid", outcome: "ok" },
    ]);
    const rows = await listActivity(fresh, { types: ["account_switched"] }, { limit: 10 });
    expect(rows.map((row) => [row.userName, row.previousUserId, row.previousUserName])).toEqual(
      expect.arrayContaining([
        ["bob", ada?.id, "ada"],
        ["bob", null, null],
      ]),
    );
    expect(rows.find((row) => row.previousUserName)?.previousUserEmail).toBe("ada@example.com");
  });

  it("deletes what's older than the cutoff, in batches", async () => {
    const fresh = await createTestDb();
    await recordActivity(
      fresh,
      Array.from({ length: 5 }, () => ({ type: "sign_in" as const, outcome: "ok" })),
    );
    await fresh.$client.query("update activity_events set at = $1", [at(1)]);
    await recordActivity(fresh, [{ type: "sign_out", outcome: "ok" }]);
    expect(await deleteActivityBefore(fresh, at(2), 3)).toBe(3);
    expect(await deleteActivityBefore(fresh, at(2), 3)).toBe(2);
    expect(await deleteActivityBefore(fresh, at(2), 3)).toBe(0);
    expect((await listActivity(fresh, {}, { limit: 10 })).map((row) => row.type)).toEqual([
      "sign_out",
    ]);
  });

  it("finds an opaque access token by its stored value", async () => {
    await db.insert(oauthAccessTokens).values({
      token: "stored-hash",
      clientId: "claude",
      userId: id.ada,
      scopes: ["openid"],
      expiresAt: at(30),
    });
    expect(await storedAccessToken(db, "stored-hash")).toEqual({
      userId: id.ada,
      clientId: "claude",
      sessionId: null,
      scopes: ["openid"],
      resources: [],
      revoked: null,
    });
    expect(await storedAccessToken(db, "other")).toBeUndefined();
  });
});
