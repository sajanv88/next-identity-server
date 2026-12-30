import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { oauthAccessTokens } from "../schema/oauth-access-tokens";
import { oauthClientResources } from "../schema/oauth-client-resources";
import { oauthClients } from "../schema/oauth-clients";
import { oauthConsents } from "../schema/oauth-consents";
import { oauthRefreshTokens } from "../schema/oauth-refresh-tokens";
import { oauthResources } from "../schema/oauth-resources";
import { users } from "../schema/users";
import { createTestDb } from "../testing/pglite";
import {
  clientOrigin,
  deleteUnusedRegisteredClients,
  linkClientToResources,
  setSelfRegisteredClientDisabled,
  syncSelfRegisteredClientResources,
} from "./registered-clients";

type TestDb = Awaited<ReturnType<typeof createTestDb>>;

const mcp = "https://mcp.example.com/mcp";
const tools = "https://tools.example.com";
const crm = "https://crm.example.com";
const discovered = "https://app.example.com/oauth/client.json";
const registered = "registered-client";

describe("self-registered clients", () => {
  let db: TestDb;

  beforeEach(async () => {
    db = await createTestDb();
    await db
      .insert(oauthResources)
      .values([mcp, tools, crm].map((identifier) => ({ identifier, name: identifier })));
    await db.insert(oauthClients).values([
      { clientId: discovered, clientDiscoveryId: "cimd", redirectUris: [] },
      { clientId: registered, redirectUris: [] },
      { clientId: "admin-made", referenceId: "admins", redirectUris: [] },
    ]);
  });

  async function linksOf(clientId: string) {
    const rows = await db
      .select({ resource: oauthClientResources.resourceId })
      .from(oauthClientResources)
      .where(eq(oauthClientResources.clientId, clientId));
    return rows.map((row) => row.resource).sort();
  }

  it("tells where a client came from", () => {
    expect(clientOrigin({ clientDiscoveryId: "cimd", userId: null, referenceId: null })).toBe(
      "metadata-document",
    );
    expect(clientOrigin({ clientDiscoveryId: null, userId: null, referenceId: null })).toBe(
      "registration",
    );
    expect(clientOrigin({ clientDiscoveryId: null, userId: null, referenceId: "admins" })).toBe(
      "admin",
    );
    expect(
      clientOrigin({
        clientDiscoveryId: null,
        userId: "5f0c6a52-2f7e-4c2b-9f53-3f5c1b7b0d11",
        referenceId: null,
      }),
    ).toBe("admin");
  });

  it("links a client to the APIs that exist, once", async () => {
    expect(await linkClientToResources(db, discovered, [mcp, "https://gone.example.com"])).toBe(1);
    expect(await linkClientToResources(db, discovered, [mcp, tools])).toBe(1);
    expect(await linksOf(discovered)).toEqual([mcp, tools]);
    expect(await linkClientToResources(db, discovered, [])).toBe(0);
  });

  it("syncs self-registered clients to the MCP servers, and leaves admin-made clients alone", async () => {
    await db.insert(oauthClientResources).values([
      { clientId: discovered, resourceId: crm },
      { clientId: registered, resourceId: crm },
      { clientId: "admin-made", resourceId: crm },
    ]);
    expect(await syncSelfRegisteredClientResources(db, [mcp, tools])).toEqual({
      linked: 4,
      unlinked: 2,
    });
    expect(await linksOf(discovered)).toEqual([mcp, tools]);
    expect(await linksOf(registered)).toEqual([mcp, tools]);
    expect(await linksOf("admin-made")).toEqual([crm]);

    // Again: nothing to do.
    expect(await syncSelfRegisteredClientResources(db, [mcp, tools])).toEqual({
      linked: 0,
      unlinked: 0,
    });
    // No MCP servers left: every self-registered client's links go.
    expect(await syncSelfRegisteredClientResources(db, [])).toEqual({ linked: 0, unlinked: 4 });
    expect(await linksOf(discovered)).toEqual([]);
    expect(await linksOf(registered)).toEqual([]);
    expect(await linksOf("admin-made")).toEqual([crm]);
  });

  it("disables and enables a self-registered client only", async () => {
    const disabled = async (clientId: string) =>
      (
        await db
          .select({ disabled: oauthClients.disabled })
          .from(oauthClients)
          .where(eq(oauthClients.clientId, clientId))
      )[0]?.disabled;
    for (const clientId of [discovered, registered]) {
      expect(await setSelfRegisteredClientDisabled(db, clientId, true)).toBe(true);
      expect(await disabled(clientId)).toBe(true);
      expect(await setSelfRegisteredClientDisabled(db, clientId, false)).toBe(true);
      expect(await disabled(clientId)).toBe(false);
    }
    expect(await setSelfRegisteredClientDisabled(db, "admin-made", true)).toBe(false);
    expect(await disabled("admin-made")).toBe(false);
    expect(await setSelfRegisteredClientDisabled(db, "nobody", true)).toBe(false);
  });

  describe("cleaning up registrations nobody used", () => {
    const day = 24 * 60 * 60 * 1000;
    const now = new Date("2026-11-29T12:00:00Z");
    const weekAgo = new Date(now.getTime() - 7 * day);
    const old = new Date(now.getTime() - 8 * day);

    async function remaining() {
      const rows = await db.select({ clientId: oauthClients.clientId }).from(oauthClients);
      return rows.map((row) => row.clientId).sort();
    }

    beforeEach(async () => {
      const [person] = await db
        .insert(users)
        .values({ name: "Person", email: "person@example.com" })
        .returning({ id: users.id });
      const userId = person?.id ?? "";
      await db.insert(oauthClients).values(
        ["unused", "recent", "consented", "with-access", "with-refresh"].map((name) => ({
          clientId: `registered-${name}`,
          redirectUris: [],
          createdAt: name === "recent" ? new Date(now.getTime() - 6 * day) : old,
        })),
      );
      // Old, unused, but not from a registration: kept.
      await db
        .update(oauthClients)
        .set({ createdAt: old })
        .where(eq(oauthClients.clientId, discovered));
      await db
        .update(oauthClients)
        .set({ createdAt: old })
        .where(eq(oauthClients.clientId, "admin-made"));
      await db
        .insert(oauthConsents)
        .values({ clientId: "registered-consented", userId, scopes: ["openid"] });
      const expiresAt = new Date(now.getTime() + day);
      await db.insert(oauthAccessTokens).values({
        token: "hashed-access",
        clientId: "registered-with-access",
        userId,
        scopes: ["openid"],
        expiresAt,
      });
      await db.insert(oauthRefreshTokens).values({
        token: "hashed-refresh",
        clientId: "registered-with-refresh",
        userId,
        scopes: ["openid"],
        expiresAt,
      });
      await db
        .insert(oauthClientResources)
        .values({ clientId: "registered-unused", resourceId: mcp });
    });

    it("deletes an old registration with no consent and no tokens, and nothing else", async () => {
      // `registered` itself was made just now: not old enough.
      expect(await deleteUnusedRegisteredClients(db, weekAgo)).toEqual(["registered-unused"]);
      expect(await remaining()).toEqual(
        [
          "admin-made",
          discovered,
          registered,
          "registered-consented",
          "registered-recent",
          "registered-with-access",
          "registered-with-refresh",
        ].sort(),
      );
      // Its link went with it.
      expect(await linksOf("registered-unused")).toEqual([]);
      expect(await deleteUnusedRegisteredClients(db, weekAgo)).toEqual([]);
    });
  });
});
