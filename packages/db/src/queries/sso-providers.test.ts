import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { accounts, sessions, ssoProviders, users } from "../schema";
import { createTestDb } from "../testing/pglite";
import {
  countSsoProviders,
  deleteSsoProvider,
  emailInSsoDomains,
  endSsoProviderSessions,
  findSsoProviderForEmail,
  getSsoProvider,
  listSsoProviders,
  ssoProvidersReady,
  updateSsoProvider,
} from "./sso-providers";

type TestDb = Awaited<ReturnType<typeof createTestDb>>;

const later = new Date("2030-01-01T00:00:00Z");

describe("sso provider queries", () => {
  let db: TestDb;
  let ada = "";
  let grace = "";

  beforeAll(async () => {
    db = await createTestDb();
    const people = await db
      .insert(users)
      .values([
        { email: "ada@acme.example", name: "Ada" },
        { email: "grace@eu.acme.example", name: "Grace" },
      ])
      .returning({ id: users.id });
    ada = people[0]?.id ?? "";
    grace = people[1]?.id ?? "";
    await db.insert(ssoProviders).values([
      {
        providerId: "acme",
        issuer: "https://idp.acme.example",
        domain: "acme.example,acme.test",
        oidcConfig: JSON.stringify({ clientId: "acme" }),
        name: "Acme",
        createdAt: new Date("2026-12-01T00:00:00Z"),
      },
      {
        providerId: "globex",
        issuer: "https://idp.globex.example",
        domain: "globex.example",
        samlConfig: JSON.stringify({ entryPoint: "https://idp.globex.example/sso" }),
        name: "Globex",
        createdAt: new Date("2026-12-02T00:00:00Z"),
      },
    ]);
    await db.insert(accounts).values([
      { accountId: "ada-at-acme", providerId: "acme", userId: ada },
      { accountId: "grace-at-acme", providerId: "acme", userId: grace },
      { accountId: "ada", providerId: "credential", userId: ada, password: "hash" },
    ]);
    await db.insert(sessions).values([
      { token: "a", userId: ada, expiresAt: later, ssoProviderId: "acme" },
      { token: "b", userId: ada, expiresAt: later },
      { token: "c", userId: grace, expiresAt: later, ssoProviderId: "acme" },
    ]);
  });

  it("matches an address at a domain or below one", () => {
    expect(emailInSsoDomains("ada@acme.example", ["acme.example"])).toBe(true);
    expect(emailInSsoDomains("grace@eu.ACME.example", ["acme.example"])).toBe(true);
    expect(emailInSsoDomains("eve@notacme.example", ["acme.example"])).toBe(false);
    expect(emailInSsoDomains("no-at-sign", ["acme.example"])).toBe(false);
  });

  it("lists providers newest first, with their protocol, domains and accounts", async () => {
    const listed = await listSsoProviders(db);
    expect(listed.map((p) => [p.providerId, p.protocol, p.domains, p.accounts])).toEqual([
      ["globex", "saml", ["globex.example"], 0],
      ["acme", "oidc", ["acme.example", "acme.test"], 2],
    ]);
    expect(await getSsoProvider(db, "acme")).toMatchObject({
      name: "Acme",
      domainVerified: false,
      oidcConfig: JSON.stringify({ clientId: "acme" }),
    });
    expect(await getSsoProvider(db, "nope")).toBeUndefined();
  });

  it("finds a provider for an address only once it's enabled and verified", async () => {
    expect(await findSsoProviderForEmail(db, "ada@acme.example")).toBeUndefined();
    expect(await ssoProvidersReady(db)).toBe(false);
    expect(await countSsoProviders(db)).toEqual({ total: 2, ready: 0 });
    // Verification is the organization's (organizations.ts); sign-in reads this copy of it.
    await db
      .update(ssoProviders)
      .set({ domainVerified: true })
      .where(eq(ssoProviders.providerId, "acme"));
    expect(await ssoProvidersReady(db)).toBe(true);
    expect(await countSsoProviders(db)).toEqual({ total: 2, ready: 1 });
    expect(await findSsoProviderForEmail(db, "grace@eu.acme.example")).toEqual({
      providerId: "acme",
      name: "Acme",
      enforced: false,
    });
    await updateSsoProvider(db, "acme", { disabled: true });
    expect(await countSsoProviders(db)).toEqual({ total: 2, ready: 0 });
    expect(await findSsoProviderForEmail(db, "ada@acme.example")).toBeUndefined();
    await updateSsoProvider(db, "acme", { disabled: false });
    // As its organization's require_sso copies it (setOrganizationRequireSso).
    await db
      .update(ssoProviders)
      .set({ enforced: true })
      .where(eq(ssoProviders.providerId, "acme"));
    expect(await findSsoProviderForEmail(db, "ada@acme.example")).toMatchObject({
      enforced: true,
    });
  });

  it("ends a provider's sessions, then deletes it with its accounts", async () => {
    expect((await endSsoProviderSessions(db, "acme")).sort()).toEqual([ada, grace].sort());
    expect(await db.select({ token: sessions.token }).from(sessions)).toEqual([{ token: "b" }]);

    await db
      .insert(sessions)
      .values({ token: "d", userId: ada, expiresAt: later, ssoProviderId: "acme" });
    expect((await deleteSsoProvider(db, "acme"))?.sort()).toEqual([ada, grace].sort());
    expect(await getSsoProvider(db, "acme")).toBeUndefined();
    expect(
      await db.select({ id: accounts.providerId }).from(accounts).where(eq(accounts.userId, ada)),
    ).toEqual([{ id: "credential" }]);
    expect(await db.select({ token: sessions.token }).from(sessions)).toEqual([{ token: "b" }]);
    expect(await deleteSsoProvider(db, "acme")).toBeUndefined();
  });
});

describe("emailInSsoDomains", () => {
  it("matches an address at a domain or below one, with one @ only", () => {
    expect(emailInSsoDomains("ada@acme.example", ["acme.example"])).toBe(true);
    expect(emailInSsoDomains("ada@EU.Acme.example", ["acme.example"])).toBe(true);
    expect(emailInSsoDomains("ada@evilacme.example", ["acme.example"])).toBe(false);
    expect(emailInSsoDomains("ceo@acme.example@evil.example", ["evil.example"])).toBe(false);
    expect(emailInSsoDomains("@acme.example", ["acme.example"])).toBe(false);
    expect(emailInSsoDomains("acme.example", ["acme.example"])).toBe(false);
  });
});
