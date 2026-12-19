import { inArray } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { oauthClientResources } from "../schema/oauth-client-resources";
import { oauthClients } from "../schema/oauth-clients";
import { oauthResources } from "../schema/oauth-resources";
import { createTestDb } from "../testing/pglite";
import {
  countOAuthClients,
  findOAuthClientsByName,
  getOAuthClient,
  getOAuthClientPublicInfo,
  listAdminServiceClients,
  listOAuthClients,
} from "./oauth-clients";

type TestDb = Awaited<ReturnType<typeof createTestDb>>;

const redirectUris = ["https://app.example.com/callback"];

describe("oauth client queries", () => {
  let db: TestDb;

  beforeAll(async () => {
    db = await createTestDb();
    const base = Date.UTC(2026, 0, 1);
    await db.insert(oauthClients).values([
      { clientId: "first", name: "First", redirectUris, createdAt: new Date(base) },
      {
        clientId: "second",
        name: "Second",
        clientSecret: "hashed-secret",
        tokenEndpointAuthMethod: "client_secret_basic",
        redirectUris,
        createdAt: new Date(base + 1000),
      },
      {
        clientId: "third",
        name: "Third",
        tokenEndpointAuthMethod: "none",
        uri: "https://third.example.com",
        referenceId: "admins",
        redirectUris,
        createdAt: new Date(base + 2000),
      },
    ]);
  });

  it("listOAuthClients is newest first and honours limit and offset", async () => {
    expect((await listOAuthClients(db)).map((c) => c.clientId)).toEqual([
      "third",
      "second",
      "first",
    ]);
    expect((await listOAuthClients(db, { limit: 1, offset: 1 })).map((c) => c.clientId)).toEqual([
      "second",
    ]);
  });

  it("countOAuthClients counts every client", async () => {
    expect(await countOAuthClients(db)).toBe(3);
  });

  it("listOAuthClients never returns the secret", async () => {
    const [row] = await listOAuthClients(db, { limit: 1 });
    expect(Object.keys(row ?? {}).sort()).toEqual([
      "clientId",
      "createdAt",
      "disabled",
      "grantTypes",
      "id",
      "metadata",
      "name",
      "origin",
      "redirectUris",
      "resources",
      "scopes",
      "tokenEndpointAuthMethod",
    ]);
  });

  it("getOAuthClientPublicInfo returns public metadata, or undefined", async () => {
    expect(await getOAuthClientPublicInfo(db, "third")).toEqual({
      clientId: "third",
      name: "Third",
      uri: "https://third.example.com",
      icon: null,
      policy: null,
      tos: null,
      disabled: false,
      origin: "admin",
    });
    // No owner: it registered itself.
    expect((await getOAuthClientPublicInfo(db, "first"))?.origin).toBe("registration");
    expect(await getOAuthClientPublicInfo(db, "missing")).toBeUndefined();
  });

  it("findOAuthClientsByName returns every client with the name, with its linked APIs", async () => {
    await db.insert(oauthResources).values([
      { identifier: "https://api.example.com", name: "API" },
      { identifier: "https://admin.example.com", name: "Admin API" },
    ]);
    await db.insert(oauthClients).values({
      clientId: "jobs",
      name: "Jobs",
      tokenEndpointAuthMethod: "client_secret_basic",
      grantTypes: ["client_credentials"],
      redirectUris: [],
    });
    await db.insert(oauthClientResources).values([
      { clientId: "jobs", resourceId: "https://api.example.com" },
      { clientId: "jobs", resourceId: "https://admin.example.com" },
    ]);

    expect(await findOAuthClientsByName(db, "Jobs")).toEqual([
      {
        clientId: "jobs",
        name: "Jobs",
        tokenEndpointAuthMethod: "client_secret_basic",
        grantTypes: ["client_credentials"],
        disabled: false,
        backchannelLogoutUri: null,
        metadata: null,
        postLogoutRedirectUris: [],
        resources: ["https://admin.example.com", "https://api.example.com"],
      },
    ]);
    expect((await findOAuthClientsByName(db, "Second")).map((c) => c.resources)).toEqual([[]]);
    expect(await findOAuthClientsByName(db, "missing")).toEqual([]);
  });

  it("getOAuthClient returns one client with its grant types and linked APIs, or undefined", async () => {
    expect(await getOAuthClient(db, "jobs")).toMatchObject({
      clientId: "jobs",
      grantTypes: ["client_credentials"],
      origin: "registration",
      resources: ["https://admin.example.com", "https://api.example.com"],
    });
    expect(await getOAuthClient(db, "third")).toMatchObject({ origin: "admin", resources: [] });
    expect(await getOAuthClient(db, "missing")).toBeUndefined();
    // The list carries the links too.
    expect((await listOAuthClients(db)).find((c) => c.clientId === "jobs")?.resources).toEqual([
      "https://admin.example.com",
      "https://api.example.com",
    ]);
  });

  it("listAdminServiceClients lists only the admins' services, by name", async () => {
    await db.insert(oauthClients).values([
      {
        clientId: "svc-b",
        name: "Billing",
        redirectUris: [],
        grantTypes: ["client_credentials"],
        referenceId: "admins",
      },
      {
        clientId: "svc-a",
        name: "Accounts",
        redirectUris: [],
        grantTypes: ["client_credentials"],
        referenceId: "admins",
      },
      // Registered itself: no owner, so not one an admin can make the platform.
      { clientId: "svc-self", name: "Self", redirectUris: [], grantTypes: ["client_credentials"] },
    ]);
    const services = await listAdminServiceClients(db);
    expect(services.map((client) => client.clientId)).toEqual(["svc-a", "svc-b"]);
    await db
      .delete(oauthClients)
      .where(inArray(oauthClients.clientId, ["svc-a", "svc-b", "svc-self"]));
  });

  it("works inside a transaction (the executor can be tx)", async () => {
    await expect(
      db.transaction(async (tx) => {
        await tx.insert(oauthClients).values({ clientId: "temp", redirectUris });
        expect(await getOAuthClientPublicInfo(tx, "temp")).toBeDefined();
        tx.rollback();
      }),
    ).rejects.toThrow();
    expect(await getOAuthClientPublicInfo(db, "temp")).toBeUndefined();
  });
});
