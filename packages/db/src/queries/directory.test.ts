import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import {
  scimIdentityTombstones,
  scimManagedConnections,
  scimSubjects,
  scimUsers,
} from "../schema/scim";
import { users } from "../schema/users";
import { createTestDb } from "../testing/pglite";
import { directoryHasAccountOff } from "./directory";
import {
  createOrganization,
  deleteOrganization,
  markOrganizationDomainsVerified,
  removeOrganizationDomain,
  setOrganizationDomains,
} from "./organizations";

type TestDb = Awaited<ReturnType<typeof createTestDb>>;

describe("an organization's directory", () => {
  let db: TestDb;
  let acme: string;

  async function account(email: string, role: "user" | "admin" = "user") {
    const [row] = await db
      .insert(users)
      .values({ name: email, email, emailVerified: true, role })
      .returning({ id: users.id });
    return row?.id ?? "";
  }

  async function link(userId: string, key: string, active = true) {
    const [row] = await db
      .insert(scimUsers)
      .values({
        connectionId: "connection",
        provisioningDomainId: acme,
        userId,
        connectionUserKey: `c:${key}`,
        userName: key,
        userNameKey: `u:${key}`,
        primaryEmail: key,
        workEmailValueIndex: "",
        emailValueIndex: "",
        displayName: key,
        formattedName: key,
        serializedEmails: "[]",
        active,
        orderKey: `o:${key}`,
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      .returning({ id: scimUsers.id });
    return row?.id ?? "";
  }

  async function tombstone(userId: string, key: string) {
    await db.insert(scimIdentityTombstones).values({
      connectionId: "connection",
      provisioningDomainId: acme,
      externalId: key,
      externalIdKey: `e:${key}`,
      userId,
      profile: "{}",
      deletedAt: new Date(),
    });
  }

  async function linkedUsers() {
    const rows = await db.select({ userId: scimUsers.userId }).from(scimUsers);
    const gone = await db
      .select({ userId: scimIdentityTombstones.userId })
      .from(scimIdentityTombstones);
    return [...rows, ...gone].map((row) => row.userId).sort();
  }

  beforeEach(async () => {
    db = await createTestDb();
    acme = randomUUID();
    await createOrganization(db, {
      id: acme,
      name: "Acme",
      domains: ["acme.example", "acme.test"],
    });
    await markOrganizationDomainsVerified(db, acme, ["acme.example", "acme.test"]);
  });

  it("lets go of accounts at a domain the organization loses, and its tombstones there", async () => {
    const ada = await account("ada@acme.example");
    const hal = await account("hal@eu.acme.test");
    const ivy = await account("ivy@acme.test");
    const halLink = await link(hal, "hal");
    await link(ada, "ada");
    await tombstone(ivy, "ivy");
    await db.insert(scimSubjects).values({
      userId: hal,
      profileSourceId: halLink,
      revision: 1,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    await removeOrganizationDomain(db, acme, "acme.test");
    expect(await linkedUsers()).toEqual([ada]);
    const [subject] = await db.select().from(scimSubjects).where(eq(scimSubjects.userId, hal));
    expect(subject?.profileSourceId).toBeNull();

    // So do setting the domains, and an admin's account at a domain it keeps.
    await db.update(users).set({ role: "admin" }).where(eq(users.id, ada));
    await setOrganizationDomains(db, acme, ["acme.example"]);
    expect(await linkedUsers()).toEqual([]);
  });

  it("goes with the organization, connections included", async () => {
    const ada = await account("ada@acme.example");
    await link(ada, "ada");
    await db.insert(scimManagedConnections).values({
      creationRequestId: "request",
      connectionId: "connection",
      provisioningDomainId: acme,
      status: "active",
      revision: 1,
      createdAt: new Date(),
      createdBy: "test",
    });

    expect(await deleteOrganization(db, acme)).toBe("deleted");
    expect(await linkedUsers()).toEqual([]);
    expect(await db.select().from(scimManagedConnections)).toEqual([]);
  });

  it("knows when a directory has the account off", async () => {
    const ada = await account("ada@acme.example");
    expect(await directoryHasAccountOff(db, ada)).toBe(false);
    const linked = await link(ada, "ada", false);
    expect(await directoryHasAccountOff(db, ada)).toBe(true);
    await db.update(scimUsers).set({ active: true }).where(eq(scimUsers.id, linked));
    expect(await directoryHasAccountOff(db, ada)).toBe(false);
    await db.delete(scimUsers);
    await tombstone(ada, "ada");
    expect(await directoryHasAccountOff(db, ada)).toBe(true);
  });
});
