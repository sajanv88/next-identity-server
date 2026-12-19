import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { ssoProviders } from "../schema/sso-providers";
import { createTestDb } from "../testing/pglite";
import {
  claimedDomains,
  countOrganizations,
  createOrganization,
  deleteOrphanOrganization,
  getOrganization,
  linkSsoProvider,
  listOrganizations,
  markOrganizationDomainsVerified,
  organizationOfProvider,
  setOrganizationDomains,
} from "./organizations";

type TestDb = Awaited<ReturnType<typeof createTestDb>>;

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
