import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { accounts } from "../schema/accounts";
import { ssoProviders } from "../schema/sso-providers";
import { users } from "../schema/users";
import { createTestDb } from "../testing/pglite";
import {
  createSetupLink,
  endOrganizationSetupLinks,
  endSetupSession,
  redeemSetupLink,
  setupSession,
  usableSetupLink,
} from "./organization-setup";
import {
  addOrganizationSsoProvider,
  createOrganization,
  getOrganization,
  markOrganizationDomainsVerified,
  organizationForSignIn,
  setOrganizationDomains,
  setOrganizationRequireSso,
  setOrganizationRequireTwoFactor,
  ssoProviderAwaitsSetup,
  twoFactorRequiredDomains,
} from "./organizations";
import {
  getSsoProvider,
  ssoProviderHasSignedIn,
  startSsoProviderTest,
  turnOnSsoProvider,
  updateSsoProvider,
} from "./sso-providers";

type TestDb = Awaited<ReturnType<typeof createTestDb>>;

const later = () => new Date(Date.now() + 24 * 60 * 60 * 1000);

describe("setup links", () => {
  let db: TestDb;
  let organizationId: string;

  beforeEach(async () => {
    db = await createTestDb();
    const made = await createOrganization(db, {
      name: "Acme",
      createdByClient: "platform",
      domains: ["acme.example"],
    });
    if (made.status !== "created") throw new Error(made.status);
    organizationId = made.id;
  });

  it("is used once, and becomes a setup session until it would have expired", async () => {
    await createSetupLink(db, {
      organizationId,
      tokenHash: "token-1",
      expiresAt: later(),
      createdByClient: "platform",
      actingUser: "ops-3",
    });
    // Looking at it doesn't use it: a chat app's preview of the link leaves it working.
    expect(await usableSetupLink(db, "token-1")).toMatchObject({
      organizationId,
      organizationName: "Acme",
    });
    expect(await usableSetupLink(db, "token-1")).toBeDefined();

    expect(await redeemSetupLink(db, "token-1", "session-1", "platform")).toMatchObject({
      organizationId,
    });
    expect(await redeemSetupLink(db, "token-1", "session-2", "platform")).toBeUndefined();
    expect(await usableSetupLink(db, "token-1")).toBeUndefined();
    expect(await setupSession(db, "session-1", "platform")).toMatchObject({ organizationId });
    expect(await setupSession(db, "session-2", "platform")).toBeUndefined();

    await endSetupSession(db, "session-1");
    expect(await setupSession(db, "session-1", "platform")).toBeUndefined();
  });

  it("works only for the platform that made it", async () => {
    await createSetupLink(db, {
      organizationId,
      tokenHash: "token-2",
      expiresAt: later(),
      createdByClient: "platform",
    });
    expect(await redeemSetupLink(db, "token-2", "session-3", "another")).toBeUndefined();
    expect(await redeemSetupLink(db, "token-2", "session-3", "platform")).toBeDefined();
    expect(await setupSession(db, "session-3", "another")).toBeUndefined();
  });

  it("ends every link of its organization, and the sessions they started", async () => {
    for (const tokenHash of ["a", "b"]) {
      await createSetupLink(db, {
        organizationId,
        tokenHash,
        expiresAt: later(),
        createdByClient: "platform",
      });
    }
    await redeemSetupLink(db, "a", "session-a", "platform");
    expect(await endOrganizationSetupLinks(db, organizationId)).toBe(2);
    expect(await setupSession(db, "session-a", "platform")).toBeUndefined();
    expect(await usableSetupLink(db, "b")).toBeUndefined();
    expect(await endOrganizationSetupLinks(db, organizationId)).toBe(0);
  });

  it("is no use once expired, or once its organization is gone", async () => {
    await createSetupLink(db, {
      organizationId,
      tokenHash: "old",
      expiresAt: new Date(Date.now() - 1000),
      createdByClient: "platform",
    });
    expect(await usableSetupLink(db, "old")).toBeUndefined();
    expect(await redeemSetupLink(db, "old", "s", "platform")).toBeUndefined();

    await createSetupLink(db, {
      organizationId,
      tokenHash: "fresh",
      expiresAt: later(),
      createdByClient: "platform",
    });
    await redeemSetupLink(db, "fresh", "fresh-session", "platform");
    await db.execute(sql`delete from organizations`);
    expect(await setupSession(db, "fresh-session", "platform")).toBeUndefined();
  });
});

describe("a provider added from a setup link", () => {
  let db: TestDb;
  let organizationId: string;

  beforeEach(async () => {
    db = await createTestDb();
    const made = await createOrganization(db, { name: "Acme", domains: ["acme.example"] });
    if (made.status !== "created") throw new Error(made.status);
    organizationId = made.id;
    await markOrganizationDomainsVerified(db, organizationId, ["acme.example"]);
    await setOrganizationRequireSso(db, organizationId, true);
  });

  const acmeProvider = {
    providerId: "acme",
    issuer: "https://login.acme.example",
    name: "Acme",
    oidcConfig: '{"clientId":"acme"}',
    samlConfig: null,
  };

  async function testUntil(): Promise<Date | null | undefined> {
    const [row] = await db
      .select({ testUntil: ssoProviders.testUntil })
      .from(ssoProviders)
      .where(eq(ssoProviders.providerId, "acme"));
    return row?.testUntil;
  }

  it("ends its test, and is the admins' from then on, when an admin turns it off during one", async () => {
    await addOrganizationSsoProvider(db, organizationId, acmeProvider);
    expect(await startSsoProviderTest(db, "acme", new Date(Date.now() + 60_000))).toBe(true);
    expect(await updateSsoProvider(db, "acme", { disabled: true })).toBe(true);
    expect(await testUntil()).toBeNull();
    expect(await ssoProviderAwaitsSetup(db, "acme")).toBe(false);
  });

  it("stays the setup's when an admin saves it off outside a test", async () => {
    await addOrganizationSsoProvider(db, organizationId, acmeProvider);
    expect(await updateSsoProvider(db, "acme", { name: "Acme Inc", disabled: true })).toBe(true);
    expect(await ssoProviderAwaitsSetup(db, "acme")).toBe(true);
  });

  it("loses its proof when its organization has no domains left", async () => {
    await addOrganizationSsoProvider(db, organizationId, acmeProvider);
    expect(await setOrganizationDomains(db, organizationId, [])).toBe("updated");
    const [row] = await db
      .select({ domainVerified: ssoProviders.domainVerified })
      .from(ssoProviders)
      .where(eq(ssoProviders.providerId, "acme"));
    expect(row).toEqual({ domainVerified: false });
  });

  it("starts off, with its organization's domains and setting, until it's tested and turned on", async () => {
    const provider = {
      providerId: "acme",
      issuer: "https://login.acme.example",
      name: "Acme",
      oidcConfig: '{"clientId":"acme"}',
      samlConfig: null,
    };
    expect(await addOrganizationSsoProvider(db, organizationId, provider)).toBe("added");
    expect(await addOrganizationSsoProvider(db, organizationId, provider)).toBe("taken");
    // An id that accounts are still under (another sign-in's) would claim them: refused.
    const [owner] = await db
      .insert(users)
      .values({ name: "Bo", email: "bo@elsewhere.example" })
      .returning({ id: users.id });
    await db
      .insert(accounts)
      .values({ userId: owner?.id ?? "", providerId: "leftover", accountId: "bo" });
    expect(
      await addOrganizationSsoProvider(db, organizationId, { ...provider, providerId: "leftover" }),
    ).toBe("taken");
    const [added] = await db
      .select({
        domain: ssoProviders.domain,
        domainVerified: ssoProviders.domainVerified,
        disabled: ssoProviders.disabled,
        enforced: ssoProviders.enforced,
        organizationId: ssoProviders.organizationId,
      })
      .from(ssoProviders)
      .where(eq(ssoProviders.providerId, "acme"));
    expect(added).toEqual({
      domain: "acme.example",
      domainVerified: true,
      disabled: true,
      enforced: true,
      organizationId,
    });

    const until = new Date(Date.now() + 15 * 60 * 1000);
    expect(await startSsoProviderTest(db, "acme", until)).toBe(true);
    const [row] = await db
      .select({ testUntil: ssoProviders.testUntil, userId: ssoProviders.userId })
      .from(ssoProviders)
      .where(eq(ssoProviders.providerId, "acme"));
    expect(row).toEqual({ testUntil: until, userId: null });

    expect(await ssoProviderHasSignedIn(db, "acme")).toBe(false);
    const [person] = await db
      .insert(users)
      .values({ name: "Ada", email: "ada@acme.example" })
      .returning({ id: users.id });
    await db
      .insert(accounts)
      .values({ userId: person?.id ?? "", providerId: "acme", accountId: "ada" });
    expect(await ssoProviderHasSignedIn(db, "acme")).toBe(true);

    expect(await ssoProviderAwaitsSetup(db, "acme")).toBe(true);
    expect(await turnOnSsoProvider(db, "acme")).toBe(true);
    // On, or off again after it was on: no longer waiting for its setup.
    expect(await ssoProviderAwaitsSetup(db, "acme")).toBe(false);
    await db
      .update(ssoProviders)
      .set({ disabled: true })
      .where(eq(ssoProviders.providerId, "acme"));
    expect(await ssoProviderAwaitsSetup(db, "acme")).toBe(false);
    await db
      .update(ssoProviders)
      .set({ disabled: false })
      .where(eq(ssoProviders.providerId, "acme"));

    // Turned on by an admin, not from the link, counts as much.
    await addOrganizationSsoProvider(db, organizationId, { ...provider, providerId: "acme-2" });
    expect(await ssoProviderAwaitsSetup(db, "acme-2")).toBe(true);
    await updateSsoProvider(db, "acme-2", { disabled: false });
    await updateSsoProvider(db, "acme-2", { disabled: true });
    expect(await ssoProviderAwaitsSetup(db, "acme-2")).toBe(false);

    // Off, never on and no admin left on it, but not added from a link: not the link's.
    await db.insert(ssoProviders).values({
      providerId: "orphan",
      issuer: "https://orphan.example",
      domain: "acme.example",
      name: "Orphan",
      organizationId,
      disabled: true,
    });
    expect(await ssoProviderAwaitsSetup(db, "orphan")).toBe(false);
    expect(await getSsoProvider(db, "acme")).toMatchObject({ disabled: false });
    // Once it's on there's nothing to test.
    expect(await startSsoProviderTest(db, "acme", until)).toBe(false);
  });
});

describe("an organization named by an app's sign-in", () => {
  it("has its name, and its provider once that can sign people in", async () => {
    const db = await createTestDb();
    const made = await createOrganization(db, { name: "Acme", domains: ["acme.example"] });
    if (made.status !== "created") throw new Error(made.status);
    const provider = {
      providerId: "acme",
      issuer: "https://login.acme.example",
      name: "Acme login",
      oidcConfig: '{"clientId":"acme"}',
      samlConfig: null,
    };
    await addOrganizationSsoProvider(db, made.id, provider);

    expect(await organizationForSignIn(db, made.id)).toEqual({
      id: made.id,
      name: "Acme",
      provider: undefined,
    });
    await markOrganizationDomainsVerified(db, made.id, ["acme.example"]);
    expect((await organizationForSignIn(db, made.id))?.provider).toBeUndefined();
    await turnOnSsoProvider(db, "acme");
    expect((await organizationForSignIn(db, made.id))?.provider).toEqual({
      providerId: "acme",
      name: "Acme login",
    });
    expect(await organizationForSignIn(db, crypto.randomUUID())).toBeUndefined();
  });
});

describe("an organization that requires two-factor", () => {
  it("names only its verified domains, and only while it requires it", async () => {
    const db = await createTestDb();
    const made = await createOrganization(db, {
      name: "Acme",
      domains: ["acme.example", "acme.test"],
    });
    const other = await createOrganization(db, { name: "Globex", domains: ["globex.example"] });
    if (made.status !== "created" || other.status !== "created") throw new Error("not created");
    await markOrganizationDomainsVerified(db, made.id, ["acme.example"]);
    await markOrganizationDomainsVerified(db, other.id, ["globex.example"]);

    expect(await twoFactorRequiredDomains(db)).toEqual([]);
    expect(await setOrganizationRequireTwoFactor(db, made.id, true)).toBe(true);
    expect(await twoFactorRequiredDomains(db)).toEqual(["acme.example"]);
    expect((await getOrganization(db, made.id))?.requireTwoFactor).toBe(true);
    await setOrganizationRequireTwoFactor(db, made.id, false);
    expect(await twoFactorRequiredDomains(db)).toEqual([]);
    expect(await setOrganizationRequireTwoFactor(db, crypto.randomUUID(), true)).toBe(false);
  });
});
