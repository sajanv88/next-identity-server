import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { oauthClientResources } from "../schema/oauth-client-resources";
import { oauthClients } from "../schema/oauth-clients";
import { oauthResources } from "../schema/oauth-resources";
import { createTestDb } from "../testing/pglite";
import {
  linkClientToResources,
  setDiscoveredClientDisabled,
  syncDiscoveredClientResources,
} from "./discovered-clients";

type TestDb = Awaited<ReturnType<typeof createTestDb>>;

const mcp = "https://mcp.example.com/mcp";
const tools = "https://tools.example.com";
const crm = "https://crm.example.com";
const discovered = "https://app.example.com/oauth/client.json";

describe("discovered clients", () => {
  let db: TestDb;

  beforeEach(async () => {
    db = await createTestDb();
    await db
      .insert(oauthResources)
      .values([mcp, tools, crm].map((identifier) => ({ identifier, name: identifier })));
    await db.insert(oauthClients).values([
      { clientId: discovered, clientDiscoveryId: "cimd", redirectUris: [] },
      { clientId: "admin-made", redirectUris: [] },
    ]);
  });

  async function linksOf(clientId: string) {
    const rows = await db
      .select({ resource: oauthClientResources.resourceId })
      .from(oauthClientResources)
      .where(eq(oauthClientResources.clientId, clientId));
    return rows.map((row) => row.resource).sort();
  }

  it("links a client to the APIs that exist, once", async () => {
    expect(await linkClientToResources(db, discovered, [mcp, "https://gone.example.com"])).toBe(1);
    expect(await linkClientToResources(db, discovered, [mcp, tools])).toBe(1);
    expect(await linksOf(discovered)).toEqual([mcp, tools]);
    expect(await linkClientToResources(db, discovered, [])).toBe(0);
  });

  it("syncs discovered clients to the MCP servers, and leaves admin-made clients alone", async () => {
    await db.insert(oauthClientResources).values([
      { clientId: discovered, resourceId: crm },
      { clientId: "admin-made", resourceId: crm },
    ]);
    expect(await syncDiscoveredClientResources(db, [mcp, tools])).toEqual({
      linked: 2,
      unlinked: 1,
    });
    expect(await linksOf(discovered)).toEqual([mcp, tools]);
    expect(await linksOf("admin-made")).toEqual([crm]);

    // Again: nothing to do.
    expect(await syncDiscoveredClientResources(db, [mcp, tools])).toEqual({
      linked: 0,
      unlinked: 0,
    });
    // No MCP servers left: every discovered client's links go.
    expect(await syncDiscoveredClientResources(db, [])).toEqual({ linked: 0, unlinked: 2 });
    expect(await linksOf(discovered)).toEqual([]);
    expect(await linksOf("admin-made")).toEqual([crm]);
  });

  it("disables and enables a discovered client only", async () => {
    const disabled = async (clientId: string) =>
      (
        await db
          .select({ disabled: oauthClients.disabled })
          .from(oauthClients)
          .where(eq(oauthClients.clientId, clientId))
      )[0]?.disabled;
    expect(await setDiscoveredClientDisabled(db, discovered, true)).toBe(true);
    expect(await disabled(discovered)).toBe(true);
    expect(await setDiscoveredClientDisabled(db, discovered, false)).toBe(true);
    expect(await disabled(discovered)).toBe(false);
    expect(await setDiscoveredClientDisabled(db, "admin-made", true)).toBe(false);
    expect(await disabled("admin-made")).toBe(false);
    expect(await setDiscoveredClientDisabled(db, "nobody", true)).toBe(false);
  });
});
