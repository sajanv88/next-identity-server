import { beforeAll, describe, expect, it } from "vitest";
import { oauthAccessTokens } from "../schema/oauth-access-tokens";
import { oauthClients } from "../schema/oauth-clients";
import { oauthConsents } from "../schema/oauth-consents";
import { oauthRefreshTokens } from "../schema/oauth-refresh-tokens";
import { users } from "../schema/users";
import { verifications } from "../schema/verifications";
import { createTestDb } from "../testing/pglite";
import {
  countClientGrants,
  listClientGrants,
  listUserGrants,
  removeUserGrant,
} from "./oauth-grants";

type TestDb = Awaited<ReturnType<typeof createTestDb>>;

describe("OAuth grants", () => {
  let db: TestDb;
  const id: Record<string, string> = {};
  const now = new Date("2026-12-25T12:00:00Z");
  const at = (day: number) => new Date(`2026-12-${String(day).padStart(2, "0")}T09:00:00Z`);
  const later = new Date("2027-01-25T00:00:00Z");

  beforeAll(async () => {
    db = await createTestDb();
    const people = await db
      .insert(users)
      .values(
        ["ada", "bob", "cy", "dee", "eve"].map((name) => ({ email: `${name}@example.com`, name })),
      )
      .returning({ id: users.id, name: users.name });
    for (const person of people) id[person.name] = person.id;
    await db.insert(oauthClients).values([
      { clientId: "claude", name: "Claude Code", redirectUris: [] },
      { clientId: "web", name: "Web app", redirectUris: [] },
    ]);
    const consent = (user: string, clientId: string, day: number, scopes: string[]) => ({
      userId: id[user] ?? "",
      clientId,
      scopes,
      resources: clientId === "claude" ? ["https://mcp.example.com/mcp"] : null,
      createdAt: at(day),
      updatedAt: at(day),
    });
    await db
      .insert(oauthConsents)
      .values([
        consent("ada", "claude", 1, ["openid", "mcp:tools"]),
        consent("ada", "web", 2, ["openid", "email"]),
        consent("bob", "claude", 3, ["openid", "mcp:tools"]),
      ]);
    const token = (
      user: string,
      clientId: string,
      day: number,
      extra: { rotatedAt?: Date; revoked?: Date; expiresAt?: Date } = {},
    ) => ({
      token: `${user}-${clientId}-${day}`,
      userId: id[user] ?? "",
      clientId,
      scopes: ["openid", "offline_access", "mcp:tools"],
      createdAt: at(day),
      expiresAt: later,
      ...extra,
    });
    await db.insert(oauthRefreshTokens).values([
      // Ada's app refreshed on the 10th; the token from the 4th was spent then.
      token("ada", "claude", 4, { rotatedAt: at(10) }),
      token("ada", "claude", 10),
      // No consent (a first-party app skips it), but a live token: access.
      token("cy", "claude", 5),
      // No consent and only an expired token: no access.
      token("dee", "claude", 6, { expiresAt: at(7) }),
      // Revoked, as signing out everywhere leaves it: no access.
      token("eve", "claude", 8, { revoked: at(9) }),
    ]);
    await db.insert(oauthAccessTokens).values({
      token: "ada-opaque",
      userId: id.ada ?? "",
      clientId: "claude",
      scopes: ["openid"],
      expiresAt: later,
    });
  });

  it("lists the people with access to a client, the most recently active first", async () => {
    const grants = await listClientGrants(db, "claude", { limit: 10, now });
    expect(grants.map((grant) => grant.name)).toEqual(["ada", "cy", "bob"]);
    expect(grants[0]).toMatchObject({
      clientName: "Claude Code",
      grantedAt: at(1),
      lastUsedAt: at(10),
      offline: true,
      resources: ["https://mcp.example.com/mcp"],
    });
    expect(grants[0]?.scopes.sort()).toEqual(["mcp:tools", "offline_access", "openid"]);
    expect(grants[2]).toMatchObject({ lastUsedAt: null, offline: false });
    expect(await countClientGrants(db, "claude", now)).toBe(3);
    expect((await listClientGrants(db, "claude", { limit: 2, offset: 2, now })).length).toBe(1);
  });

  it("lists the apps a person gave access", async () => {
    const grants = await listUserGrants(db, id.ada ?? "", now);
    expect(grants.map((grant) => grant.clientId)).toEqual(["claude", "web"]);
    expect(await listUserGrants(db, id.eve ?? "", now)).toEqual([]);
  });

  it("removes one person's access to one app, and only that", async () => {
    const code = (user: string, clientId: string, state = "s") =>
      JSON.stringify({
        type: "authorization_code",
        query: { client_id: clientId, scope: "openid", state },
        sessionId: "s",
        userId: id[user] ?? "",
      });
    await db.insert(verifications).values([
      { identifier: "code-ada-claude", value: code("ada", "claude"), expiresAt: later },
      // The app chooses its state: values Postgres's jsonb refuses, which JSON.parse takes.
      { identifier: "code-ada-nul", value: code("ada", "claude", "\u0000"), expiresAt: later },
      {
        identifier: "code-ada-surrogate",
        value: code("ada", "claude", "\ud800"),
        expiresAt: later,
      },
      { identifier: "code-ada-web", value: code("ada", "web"), expiresAt: later },
      { identifier: "code-cy-claude", value: code("cy", "claude"), expiresAt: later },
      { identifier: "reset-password", value: id.ada ?? "", expiresAt: later },
    ]);

    expect(await removeUserGrant(db, id.ada ?? "", "claude", now)).toBe(true);
    expect((await listUserGrants(db, id.ada ?? "", now)).map((grant) => grant.clientId)).toEqual([
      "web",
    ]);
    const refresh = await db.query.oauthRefreshTokens.findMany({
      columns: { token: true, revoked: true },
    });
    const revoked = Object.fromEntries(refresh.map((row) => [row.token, row.revoked]));
    expect(revoked).toMatchObject({
      "ada-claude-4": now,
      "ada-claude-10": now,
      "cy-claude-5": null,
    });
    const [opaque] = await db.query.oauthAccessTokens.findMany({ columns: { revoked: true } });
    expect(opaque?.revoked).toEqual(now);
    expect(await countClientGrants(db, "claude", now)).toBe(2);
    // The code it hadn't exchanged yet is gone too, and nothing else.
    const left = await db.query.verifications.findMany({ columns: { identifier: true } });
    expect(left.map((row) => row.identifier).sort()).toEqual([
      "code-ada-web",
      "code-cy-claude",
      "reset-password",
    ]);
    expect(await removeUserGrant(db, id.ada ?? "", "claude", now)).toBe(false);
  });
});
