import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { oauthClients } from "../schema/oauth-clients";
import { ssoProviders } from "../schema/sso-providers";
import { users } from "../schema/users";
import { createTestDb } from "../testing/pglite";
import { latestAdminAction, recordAdminAction } from "./admin-actions";
import { countUsers, listUsers } from "./admin-users";
import {
  claimedDomains,
  countOrganizations,
  countPlatformOrganizations,
  createOrganization,
  deleteOrganization,
  deleteOrphanOrganization,
  getOrganization,
  getPlatformClientId,
  linkSsoProvider,
  listOrganizationActions,
  listOrganizations,
  markOrganizationDomainsVerified,
  organizationOfProvider,
  recordOrganizationAction,
  removeOrganizationDomain,
  renameOrganization,
  setOrganizationDomains,
  setOrganizationRequireSso,
  setPlatformClient,
  verifiedDomainsOf,
} from "./organizations";

type TestDb = Awaited<ReturnType<typeof createTestDb>>;

const MIGRATION = "20261219105854_organization_require_sso";

async function addProvider(db: TestDb, providerId: string, domain: string, verified = false) {
  await db.insert(ssoProviders).values({
    providerId,
    issuer: `https://${providerId}.example.com`,
    domain,
    domainVerified: verified,
    name: providerId,
  });
}

async function providerColumns(db: TestDb, providerId: string) {
  const [row] = await db
    .select({ domain: ssoProviders.domain, domainVerified: ssoProviders.domainVerified })
    .from(ssoProviders)
    .where(eq(ssoProviders.providerId, providerId));
  return row;
}

async function enforced(db: TestDb, providerId: string) {
  const [row] = await db
    .select({ enforced: ssoProviders.enforced })
    .from(ssoProviders)
    .where(eq(ssoProviders.providerId, providerId));
  return row?.enforced;
}

async function created(db: TestDb, name: string, domains: string[]) {
  const result = await createOrganization(db, { name, domains });
  if (result.status !== "created") throw new Error(`not created: ${result.status}`);
  return result.id;
}

describe("organizations", () => {
  let db: TestDb;

  beforeEach(async () => {
    db = await createTestDb();
  });

  it("creates one with its domains unverified, under a given id or a new one", async () => {
    const platformId = "7d2c2f46-29a8-4f3c-9d62-0b8f1f2e5a10";
    const made = await createOrganization(db, {
      id: platformId,
      name: "Acme",
      createdByClient: "platform",
      domains: ["acme.com", "acme.co.uk", "acme.com"],
    });
    expect(made).toEqual({ status: "created", id: platformId });
    expect(await getOrganization(db, platformId)).toMatchObject({
      name: "Acme",
      createdByClient: "platform",
      domains: [
        { domain: "acme.co.uk", verified: false, legacyProviderId: null },
        { domain: "acme.com", verified: false, legacyProviderId: null },
      ],
      providers: [],
    });
    expect(await created(db, "Globex", ["globex.com"])).toEqual(expect.any(String));
    expect(await countOrganizations(db)).toBe(2);
  });

  it("refuses a domain another organization claims, and leaves nothing behind", async () => {
    await created(db, "Acme", ["acme.com"]);
    expect(
      await createOrganization(db, { name: "Impostor", domains: ["new.com", "acme.com"] }),
    ).toEqual({
      status: "domain-taken",
      domains: ["acme.com"],
    });
    expect(await countOrganizations(db)).toBe(1);
    expect(await claimedDomains(db, ["new.com"])).toEqual([]);
  });

  it("copies its domains to its providers as the SSO plugin reads them", async () => {
    const id = await created(db, "Acme", ["acme.com", "acme.io"]);
    await addProvider(db, "acme", "acme.com,acme.io");
    expect(await linkSsoProvider(db, "acme", id)).toBe(true);
    expect(await organizationOfProvider(db, "acme")).toBe(id);
    // None verified: all of them, unverified, so the provider signs nobody in.
    expect(await providerColumns(db, "acme")).toEqual({
      domain: "acme.com,acme.io",
      domainVerified: false,
    });

    // One verified: only that one, verified, so the other signs nobody in yet.
    expect(await markOrganizationDomainsVerified(db, id, ["acme.io"])).toBe(1);
    expect(await providerColumns(db, "acme")).toEqual({ domain: "acme.io", domainVerified: true });
    expect(await markOrganizationDomainsVerified(db, id, ["acme.io"])).toBe(0);
  });

  it("keeps a domain's verification when the list changes, and drops removed ones", async () => {
    const id = await created(db, "Acme", ["acme.com"]);
    await addProvider(db, "acme", "acme.com");
    await linkSsoProvider(db, "acme", id);
    await markOrganizationDomainsVerified(db, id, ["acme.com"]);

    expect(await setOrganizationDomains(db, id, ["acme.com", "acme.dev"])).toBe("updated");
    expect((await getOrganization(db, id))?.domains).toEqual([
      { domain: "acme.com", verified: true, legacyProviderId: null },
      { domain: "acme.dev", verified: false, legacyProviderId: null },
    ]);
    expect(await providerColumns(db, "acme")).toEqual({ domain: "acme.com", domainVerified: true });

    expect(await setOrganizationDomains(db, id, ["acme.dev"])).toBe("updated");
    expect(await providerColumns(db, "acme")).toEqual({
      domain: "acme.dev",
      domainVerified: false,
    });
  });

  it("refuses to take another organization's domain, and answers not-found", async () => {
    const acme = await created(db, "Acme", ["acme.com"]);
    const globex = await created(db, "Globex", ["globex.com"]);
    expect(await setOrganizationDomains(db, globex, ["globex.com", "acme.com"])).toBe(
      "domain-taken",
    );
    expect((await getOrganization(db, globex))?.domains.map((d) => d.domain)).toEqual([
      "globex.com",
    ]);
    expect((await getOrganization(db, acme))?.domains.map((d) => d.domain)).toEqual(["acme.com"]);
    expect(
      await setOrganizationDomains(db, "00000000-0000-4000-8000-000000000000", ["x.com"]),
    ).toBe("not-found");
  });

  it("lists them newest first, with their providers", async () => {
    const first = await created(db, "First", ["first.com"]);
    await db.execute(
      sql`update organizations set created_at = now() - interval '1 day' where id = ${first}`,
    );
    const second = await created(db, "Second", ["second.com"]);
    await addProvider(db, "second-sso", "second.com");
    await linkSsoProvider(db, "second-sso", second);
    const listed = await listOrganizations(db);
    expect(listed.map((o) => o.name)).toEqual(["Second", "First"]);
    expect(listed[0]?.providers).toEqual([
      { providerId: "second-sso", name: "second-sso", disabled: false },
    ]);
    expect(await listOrganizations(db, { limit: 1, offset: 1 })).toHaveLength(1);
  });

  it("deletes one made here once its last provider is gone, never the platform's", async () => {
    const local = await created(db, "Acme", ["acme.com"]);
    await addProvider(db, "acme", "acme.com");
    await linkSsoProvider(db, "acme", local);
    expect(await deleteOrphanOrganization(db, local)).toBe(false);
    await db.delete(ssoProviders).where(eq(ssoProviders.providerId, "acme"));
    expect(await deleteOrphanOrganization(db, local)).toBe(true);
    expect(await claimedDomains(db, ["acme.com"])).toEqual([]);

    const platform = await createOrganization(db, {
      name: "Globex",
      createdByClient: "platform",
      domains: ["globex.com"],
    });
    if (platform.status !== "created") throw new Error("not created");
    expect(await deleteOrphanOrganization(db, platform.id)).toBe(false);
  });

  it("works inside a transaction", async () => {
    await expect(
      db.transaction(async (tx) => {
        await created(tx as unknown as TestDb, "Temp", ["temp.com"]);
        tx.rollback();
      }),
    ).rejects.toThrow();
    expect(await countOrganizations(db)).toBe(0);
  });
});

describe("an organization's accounts and changes", () => {
  let db: TestDb;

  beforeEach(async () => {
    db = await createTestDb();
  });

  it("finds the accounts at its verified domains and below, and nobody else", async () => {
    const id = await created(db, "Acme", ["acme.com", "acme.dev"]);
    await markOrganizationDomainsVerified(db, id, ["acme.com"]);
    expect(await verifiedDomainsOf(db, id)).toEqual(["acme.com"]);
    await db.insert(users).values([
      { name: "Ada", email: "ada@acme.com" },
      { name: "Eu", email: "eu@eu.acme.com" },
      { name: "Dev", email: "dev@acme.dev" },
      { name: "Not", email: "x@notacme.com" },
      { name: "Trick", email: "acme.com@evil.example" },
      { name: "Wild", email: "w@acme_com" },
    ]);
    const domains = await verifiedDomainsOf(db, id);
    const managed = await listUsers(db, { domains, limit: 10 });
    expect(managed.map((user) => user.email).sort()).toEqual(["ada@acme.com", "eu@eu.acme.com"]);
    expect(await countUsers(db, { domains })).toBe(2);
    expect(await countUsers(db, { domains: [] })).toBe(0);
  });

  it("renames, removes one domain, and deletes once no provider is left", async () => {
    const id = await created(db, "Acme", ["acme.com", "acme.dev"]);
    expect(await renameOrganization(db, id, "Acme Inc.")).toBe(true);
    await addProvider(db, "acme", "acme.com,acme.dev");
    await linkSsoProvider(db, "acme", id);
    await markOrganizationDomainsVerified(db, id, ["acme.com", "acme.dev"]);

    expect(await removeOrganizationDomain(db, id, "acme.com")).toBe(true);
    expect(await removeOrganizationDomain(db, id, "acme.com")).toBe(false);
    expect(await providerColumns(db, "acme")).toEqual({ domain: "acme.dev", domainVerified: true });
    expect(await removeOrganizationDomain(db, id, "acme.dev")).toBe(true);
    expect((await providerColumns(db, "acme"))?.domainVerified).toBe(false);

    expect(await deleteOrganization(db, id)).toBe("has-providers");
    await db.delete(ssoProviders).where(eq(ssoProviders.providerId, "acme"));
    expect(await deleteOrganization(db, id)).toBe("deleted");
    expect(await deleteOrganization(db, id)).toBe("not-found");
  });

  it("keeps its history, and outlives it", async () => {
    const id = await created(db, "Acme", ["acme.com"]);
    const [admin] = await db
      .insert(users)
      .values({ name: "Grace", email: "grace@example.com", role: "admin" })
      .returning({ id: users.id });
    await recordOrganizationAction(db, {
      organizationId: id,
      action: "organization.create",
      actor: { clientId: "platform" },
      actingUser: "platform-user-7",
    });
    // Written in the same instant, rows would sort by their random ids: give them their order.
    await db.execute(sql`update organization_actions set created_at = now() - interval '1 minute'`);
    await recordOrganizationAction(db, {
      organizationId: id,
      action: "organization.domain_remove",
      actor: { userId: admin?.id ?? "" },
      detail: "acme.com",
    });
    await deleteOrganization(db, id);
    const history = await listOrganizationActions(db, id);
    expect(
      history.map((entry) => [
        entry.action,
        entry.actorName,
        entry.actorClientId,
        entry.actingUser,
        entry.detail,
      ]),
    ).toEqual([
      ["organization.domain_remove", "Grace", null, null, "acme.com"],
      ["organization.create", null, "platform", "platform-user-7", null],
    ]);
  });

  it("records which organization a service acted for", async () => {
    const id = await created(db, "Acme", ["acme.com"]);
    const [person] = await db
      .insert(users)
      .values({ name: "Ada", email: "ada@acme.com" })
      .returning({ id: users.id });
    await recordAdminAction(db, {
      action: "user.disable",
      targetUserId: person?.id ?? "",
      actor: { clientId: "platform" },
      organizationId: id,
      actingUser: "platform-user-7",
    });
    expect(await latestAdminAction(db, person?.id ?? "", "user.disable")).toMatchObject({
      actorClientId: "platform",
      organizationId: id,
    });
  });
});

describe("the platform's client", () => {
  let db: TestDb;
  let adminId: string;

  beforeEach(async () => {
    db = await createTestDb();
    await db.insert(oauthClients).values(
      ["old-platform", "new-platform"].map((clientId) => ({
        clientId,
        redirectUris: [],
        grantTypes: ["client_credentials"],
        referenceId: "admins",
      })),
    );
    const [admin] = await db
      .insert(users)
      .values({ name: "Grace", email: "grace@example.com", role: "admin" })
      .returning({ id: users.id });
    adminId = admin?.id ?? "";
  });

  it("is none until an admin chooses one, and none again when that client is deleted", async () => {
    expect(await getPlatformClientId(db)).toBeNull();
    await setPlatformClient(db, { clientId: "old-platform", updatedBy: adminId });
    expect(await getPlatformClientId(db)).toBe("old-platform");
    await db.delete(oauthClients).where(eq(oauthClients.clientId, "old-platform"));
    expect(await getPlatformClientId(db)).toBeNull();
  });

  it("takes the platform's organizations along, and records each move", async () => {
    const theirs = await createOrganization(db, {
      name: "Acme",
      domains: ["acme.com"],
      createdByClient: "old-platform",
    });
    const ours = await created(db, "Globex", ["globex.com"]);
    if (theirs.status !== "created") throw new Error(theirs.status);
    await setPlatformClient(db, { clientId: "old-platform", updatedBy: adminId });

    expect(await setPlatformClient(db, { clientId: "new-platform", updatedBy: adminId })).toEqual({
      moved: 1,
    });
    expect((await getOrganization(db, theirs.id))?.createdByClient).toBe("new-platform");
    expect((await getOrganization(db, ours))?.createdByClient).toBeNull();
    expect(await countPlatformOrganizations(db)).toBe(1);
    const [move] = await listOrganizationActions(db, theirs.id);
    expect(move).toMatchObject({
      action: "organization.platform_change",
      actorName: "Grace",
      detail: "old-platform",
    });

    // Choosing none leaves them where they are, for whichever client comes next.
    expect(await setPlatformClient(db, { clientId: null, updatedBy: adminId })).toEqual({
      moved: 0,
    });
    expect((await getOrganization(db, theirs.id))?.createdByClient).toBe("new-platform");
  });
});

describe("requiring single sign-on", () => {
  it("is the organization's, copied to every provider it has or gets", async () => {
    const db = await createTestDb();
    const id = await created(db, "Acme", ["acme.com"]);
    await addProvider(db, "acme-oidc", "acme.com");
    await linkSsoProvider(db, "acme-oidc", id);
    expect((await getOrganization(db, id))?.requireSso).toBe(false);

    expect(await setOrganizationRequireSso(db, id, true)).toBe(true);
    expect((await getOrganization(db, id))?.requireSso).toBe(true);
    expect(await enforced(db, "acme-oidc")).toBe(true);

    // A provider added later takes it too, and so does a change of domains.
    await addProvider(db, "acme-saml", "acme.com");
    expect(await enforced(db, "acme-saml")).toBe(false);
    await linkSsoProvider(db, "acme-saml", id);
    expect(await enforced(db, "acme-saml")).toBe(true);

    await setOrganizationRequireSso(db, id, false);
    expect([await enforced(db, "acme-oidc"), await enforced(db, "acme-saml")]).toEqual([
      false,
      false,
    ]);
    expect(await setOrganizationRequireSso(db, crypto.randomUUID(), true)).toBe(false);
  });

  it("comes from the providers on an existing deployment, without changing anyone's sign-in", async () => {
    const statements = readFileSync(
      fileURLToPath(new URL(`../../drizzle/${MIGRATION}/migration.sql`, import.meta.url)),
      "utf8",
    )
      .split("--> statement-breakpoint")
      .filter((statement) => /^\s*(?:--[^\n]*\n\s*)*UPDATE/i.test(statement));
    expect(statements).toHaveLength(2);

    const db = await createTestDb();
    const acme = await created(db, "Acme", ["acme.com"]);
    const globex = await created(db, "Globex", ["globex.com"]);
    await addProvider(db, "acme", "acme.com");
    await addProvider(db, "globex", "globex.com");
    await linkSsoProvider(db, "acme", acme);
    await linkSsoProvider(db, "globex", globex);
    // As a provider was before: enforced on its own.
    await db
      .update(ssoProviders)
      .set({ enforced: true })
      .where(eq(ssoProviders.providerId, "acme"));

    for (const statement of statements) await db.execute(sql.raw(statement));
    expect((await getOrganization(db, acme))?.requireSso).toBe(true);
    expect((await getOrganization(db, globex))?.requireSso).toBe(false);
    expect([await enforced(db, "acme"), await enforced(db, "globex")]).toEqual([true, false]);
  });
});

describe("the migration that gives providers organizations", () => {
  // The data step, run again on providers made "before" it: the schema migration has already run
  // on the empty test database, so this is what an existing deployment's providers go through.
  const statements = readFileSync(
    fileURLToPath(
      new URL(
        "../../drizzle/20261219075903_organizations_from_providers/migration.sql",
        import.meta.url,
      ),
    ),
    "utf8",
  ).split("--> statement-breakpoint");

  async function migrate(db: TestDb) {
    for (const statement of statements) await db.execute(sql.raw(statement));
  }

  it("gives each provider an organization of its own, keeping what was verified", async () => {
    const db = await createTestDb();
    await addProvider(db, "acme", "Acme.com, acme.io", true);
    await addProvider(db, "globex", "globex.com");
    await migrate(db);

    const acme = await organizationOfProvider(db, "acme");
    const globex = await organizationOfProvider(db, "globex");
    expect(acme).toEqual(expect.any(String));
    expect(globex).not.toBe(acme);
    expect(await getOrganization(db, acme ?? "")).toMatchObject({
      name: "acme",
      createdByClient: null,
      domains: [
        { domain: "acme.com", verified: true, legacyProviderId: "acme" },
        { domain: "acme.io", verified: true, legacyProviderId: "acme" },
      ],
      providers: [{ providerId: "acme" }],
    });
    expect((await getOrganization(db, globex ?? ""))?.domains).toEqual([
      { domain: "globex.com", verified: false, legacyProviderId: "globex" },
    ]);
    // Sign-in reads the provider's own columns, which the migration doesn't touch.
    expect(await providerColumns(db, "acme")).toEqual({
      domain: "Acme.com, acme.io",
      domainVerified: true,
    });

    // Twice is the same as once.
    await migrate(db);
    expect(await countOrganizations(db)).toBe(2);
  });
});
