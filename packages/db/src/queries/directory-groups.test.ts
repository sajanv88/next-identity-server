import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { scimGroupMembers, scimGroups, scimUsers } from "../schema/scim";
import { users } from "../schema/users";
import { createTestDb } from "../testing/pglite";
import { countUsers, listUsers } from "./admin-users";
import {
  countDirectoryGroups,
  getDirectoryGroup,
  listAccountDirectoryGroups,
  listDirectoryGroups,
} from "./directory";
import { createOrganization, markOrganizationDomainsVerified } from "./organizations";

type TestDb = Awaited<ReturnType<typeof createTestDb>>;

describe("an organization's directory groups", () => {
  let db: TestDb;
  const acme = randomUUID();
  const globex = randomUUID();
  const group: Record<string, string> = {};
  const person: Record<string, string> = {};

  async function account(key: string, email: string, role: "user" | "admin" = "user") {
    const [row] = await db
      .insert(users)
      .values({ name: key, email, emailVerified: true, role })
      .returning({ id: users.id });
    person[key] = row?.id ?? "";
  }

  async function link(organizationId: string, key: string) {
    const [row] = await db
      .insert(scimUsers)
      .values({
        connectionId: `connection:${organizationId}`,
        provisioningDomainId: organizationId,
        userId: person[key] ?? "",
        connectionUserKey: `c:${organizationId}:${key}`,
        userName: key,
        userNameKey: `u:${organizationId}:${key}`,
        primaryEmail: key,
        workEmailValueIndex: "",
        emailValueIndex: "",
        displayName: key,
        formattedName: key,
        serializedEmails: "[]",
        active: true,
        orderKey: `o:${organizationId}:${key}`,
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      .returning({ id: scimUsers.id });
    return row?.id ?? "";
  }

  async function addGroup(organizationId: string, name: string, members: string[]) {
    const [row] = await db
      .insert(scimGroups)
      .values({
        connectionId: `connection:${organizationId}`,
        provisioningDomainId: organizationId,
        displayName: name,
        displayNameKey: `d:${organizationId}:${name}`,
        externalId: `ext-${name}`,
        externalIdKey: `e:${organizationId}:${name}`,
        orderKey: `o:${organizationId}:${name}`,
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      .returning({ id: scimGroups.id });
    group[`${organizationId === acme ? "acme" : "globex"}:${name}`] = row?.id ?? "";
    const groupId = row?.id ?? "";
    for (const scimUserId of members) {
      await db.insert(scimGroupMembers).values({
        connectionId: `connection:${organizationId}`,
        groupId,
        scimUserId,
        membershipKey: `m:${groupId}:${scimUserId}`,
        createdAt: new Date(),
      });
    }
  }

  beforeAll(async () => {
    db = await createTestDb();
    await createOrganization(db, { id: acme, name: "Acme", domains: ["acme.example"] });
    await markOrganizationDomainsVerified(db, acme, ["acme.example"]);
    await createOrganization(db, { id: globex, name: "Globex", domains: ["globex.example"] });
    await markOrganizationDomainsVerified(db, globex, ["globex.example"]);

    await account("ada", "ada@acme.example");
    await account("bob", "bob@acme.example");
    await account("root", "root@acme.example", "admin");
    await account("gus", "gus@globex.example");
    const ada = await link(acme, "ada");
    const bob = await link(acme, "bob");
    const root = await link(acme, "root");
    const gus = await link(globex, "gus");
    await addGroup(acme, "Engineering", [ada, bob, root]);
    await addGroup(acme, "Finance", [bob]);
    await addGroup(acme, "Alumni", []);
    await addGroup(globex, "Engineering", [gus]);
  });

  it("lists one organization's groups by name, with how many each holds", async () => {
    const groups = await listDirectoryGroups(db, acme, { limit: 10 });
    expect(groups.map((g) => [g.displayName, g.members, g.externalId])).toEqual([
      ["Alumni", 0, "ext-Alumni"],
      ["Engineering", 3, "ext-Engineering"],
      ["Finance", 1, "ext-Finance"],
    ]);
    expect(await countDirectoryGroups(db, acme)).toBe(3);
    expect(await countDirectoryGroups(db, globex)).toBe(1);
    expect(
      (await listDirectoryGroups(db, acme, { limit: 1, offset: 1 })).map((g) => g.displayName),
    ).toEqual(["Engineering"]);
  });

  it("finds a group only in its own organization", async () => {
    const engineering = await listDirectoryGroups(db, globex, { limit: 1 });
    const globexGroup = engineering[0]?.id ?? "";
    expect(await getDirectoryGroup(db, globex, globexGroup)).toMatchObject({ members: 1 });
    expect(await getDirectoryGroup(db, acme, globexGroup)).toBeUndefined();
  });

  it("lists a group's members as the account list does: managed accounts, never an admin's", async () => {
    const filter = {
      domains: ["acme.example"],
      directoryGroup: { organizationId: acme, groupId: group["acme:Engineering"] ?? "" },
    };
    const members = await listUsers(db, { ...filter, limit: 10 });
    expect(members.map((m) => m.name).sort()).toEqual(["ada", "bob"]);
    expect(await countUsers(db, filter)).toBe(2);
    // Acme's group, asked for under Globex, holds nobody.
    expect(
      await countUsers(db, {
        domains: ["globex.example"],
        directoryGroup: { organizationId: globex, groupId: group["acme:Engineering"] ?? "" },
      }),
    ).toBe(0);
  });

  it("lists the groups an account is in, in that organization only", async () => {
    const groups = await listAccountDirectoryGroups(db, acme, person.bob ?? "");
    expect(groups.map((g) => g.displayName)).toEqual(["Engineering", "Finance"]);
    expect(await listAccountDirectoryGroups(db, globex, person.bob ?? "")).toEqual([]);
    expect(await listAccountDirectoryGroups(db, acme, person.gus ?? "")).toEqual([]);
  });
});
