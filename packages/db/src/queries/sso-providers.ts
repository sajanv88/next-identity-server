import { and, count, desc, eq, isNotNull, sql } from "drizzle-orm";
import type { Executor } from "../executor";
import { accounts, sessions, ssoProviders } from "../schema";

// Company identity providers (@better-auth/sso's rows), for the admin screen and the sign-in
// policy. The plugin adds providers and signs people in through them; everything an admin
// changes afterwards goes through these, because the plugin only lets the admin who added a
// provider change it, and here every admin shares them.

export type SsoProtocol = "oidc" | "saml";

export type SsoProviderSummary = {
  providerId: string;
  name: string;
  protocol: SsoProtocol;
  issuer: string;
  domains: string[];
  domainVerified: boolean;
  disabled: boolean;
  enforced: boolean;
  allowSignUp: boolean;
  accounts: number;
  createdAt: Date;
};

export type SsoProviderDetail = SsoProviderSummary & {
  oidcConfig: string | null;
  samlConfig: string | null;
};

/** The plugin keeps a provider's domains as one comma-separated string. */
export function ssoDomains(domain: string): string[] {
  return domain
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter((item) => item !== "");
}

/**
 * Whether an address is at one of the domains or below one, as the plugin matches them. One
 * `@` only: the plugin reads the host after the first, so `a@x.com@y.com` is no one's.
 */
export function emailInSsoDomains(email: string, domains: readonly string[]): boolean {
  const parts = email.split("@");
  if (parts.length !== 2 || !parts[0]) return false;
  const host = (parts[1] ?? "").toLowerCase();
  return domains.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

const columns = {
  providerId: ssoProviders.providerId,
  name: ssoProviders.name,
  issuer: ssoProviders.issuer,
  domain: ssoProviders.domain,
  domainVerified: ssoProviders.domainVerified,
  disabled: ssoProviders.disabled,
  enforced: ssoProviders.enforced,
  allowSignUp: ssoProviders.allowSignUp,
  oidcConfig: ssoProviders.oidcConfig,
  samlConfig: ssoProviders.samlConfig,
  createdAt: ssoProviders.createdAt,
  accounts: count(accounts.id),
};

type Row = Awaited<ReturnType<typeof selectProviders>>[number];

function detail(row: Row): SsoProviderDetail {
  const { domain, ...rest } = row;
  return {
    ...rest,
    protocol: row.samlConfig ? "saml" : "oidc",
    domains: ssoDomains(domain),
    accounts: Number(row.accounts),
  };
}

function summary(row: Row): SsoProviderSummary {
  const { oidcConfig: _oidc, samlConfig: _saml, ...rest } = detail(row);
  return rest;
}

function selectProviders(db: Executor) {
  return db
    .select(columns)
    .from(ssoProviders)
    .leftJoin(accounts, eq(accounts.providerId, ssoProviders.providerId))
    .groupBy(ssoProviders.id);
}

/** Every provider, newest first, with how many accounts sign in through it. */
export async function listSsoProviders(db: Executor): Promise<SsoProviderSummary[]> {
  const rows = await selectProviders(db).orderBy(desc(ssoProviders.createdAt));
  return rows.map(summary);
}

export async function getSsoProvider(
  db: Executor,
  providerId: string,
): Promise<SsoProviderDetail | undefined> {
  const [row] = await selectProviders(db).where(eq(ssoProviders.providerId, providerId));
  return row ? detail(row) : undefined;
}

/** How many providers there are, and how many can sign people in (enabled and verified). */
export async function countSsoProviders(db: Executor): Promise<{ total: number; ready: number }> {
  const [row] = await db
    .select({
      total: count(),
      ready: count(
        sql`case when ${ssoProviders.disabled} = false and ${ssoProviders.domainVerified} then 1 end`,
      ),
    })
    .from(ssoProviders);
  return { total: row?.total ?? 0, ready: row?.ready ?? 0 };
}

/** Whether any provider can sign people in: enabled, with its domains verified. */
export async function ssoProvidersReady(db: Executor): Promise<boolean> {
  const [row] = await db
    .select({ id: ssoProviders.id })
    .from(ssoProviders)
    .where(and(eq(ssoProviders.disabled, false), eq(ssoProviders.domainVerified, true)))
    .limit(1);
  return row !== undefined;
}

/** The enabled provider with a verified domain this address is at, if any. */
export async function findSsoProviderForEmail(
  db: Executor,
  email: string,
): Promise<{ providerId: string; name: string; enforced: boolean } | undefined> {
  const rows = await db
    .select({
      providerId: ssoProviders.providerId,
      name: ssoProviders.name,
      domain: ssoProviders.domain,
      enforced: ssoProviders.enforced,
    })
    .from(ssoProviders)
    .where(and(eq(ssoProviders.disabled, false), eq(ssoProviders.domainVerified, true)));
  const found = rows.find((row) => emailInSsoDomains(email, ssoDomains(row.domain)));
  return found && { providerId: found.providerId, name: found.name, enforced: found.enforced };
}

export async function ssoProviderIdTaken(db: Executor, providerId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: ssoProviders.id })
    .from(ssoProviders)
    .where(eq(ssoProviders.providerId, providerId));
  return row !== undefined;
}

export async function updateSsoProvider(
  db: Executor,
  providerId: string,
  // `enforced` isn't here: it's a copy of its organization's require_sso (setOrganizationRequireSso).
  changes: Partial<{ name: string; disabled: boolean; allowSignUp: boolean }>,
): Promise<boolean> {
  const updated = await db
    .update(ssoProviders)
    .set({
      ...changes,
      ...(changes.disabled === false
        ? { enabledAt: sql`coalesce(${ssoProviders.enabledAt}, now())` }
        : {}),
      // Off by an admin ends a test sign-in window, and one that was under test is the admins'
      // from then on: its setup link can't test it or turn it on again.
      ...(changes.disabled === true
        ? {
            testUntil: null,
            addedFromSetup: sql`${ssoProviders.addedFromSetup} and not coalesce(${ssoProviders.testUntil} > now(), false)`,
          }
        : {}),
    })
    .where(eq(ssoProviders.providerId, providerId))
    .returning({ id: ssoProviders.id });
  return updated.length > 0;
}

export async function setSsoProviderOidcConfig(
  db: Executor,
  providerId: string,
  oidcConfig: string,
): Promise<boolean> {
  const updated = await db
    .update(ssoProviders)
    .set({ oidcConfig })
    .where(and(eq(ssoProviders.providerId, providerId), isNotNull(ssoProviders.oidcConfig)))
    .returning({ id: ssoProviders.id });
  return updated.length > 0;
}

export async function setSsoProviderSamlConfig(
  db: Executor,
  providerId: string,
  samlConfig: string,
): Promise<boolean> {
  const updated = await db
    .update(ssoProviders)
    .set({ samlConfig })
    .where(and(eq(ssoProviders.providerId, providerId), isNotNull(ssoProviders.samlConfig)))
    .returning({ id: ssoProviders.id });
  return updated.length > 0;
}

/** The sessions that came through the provider, for ending each through Better Auth. */
export async function ssoProviderSessions(
  db: Executor,
  providerId: string,
): Promise<{ token: string; userId: string }[]> {
  return db
    .select({ token: sessions.token, userId: sessions.userId })
    .from(sessions)
    .where(eq(sessions.ssoProviderId, providerId));
}

/** Ends every session that came through the provider; returns whose they were. */
export async function endSsoProviderSessions(db: Executor, providerId: string): Promise<string[]> {
  const ended = await db
    .delete(sessions)
    .where(eq(sessions.ssoProviderId, providerId))
    .returning({ userId: sessions.userId });
  return [...new Set(ended.map((row) => row.userId))];
}

/**
 * Deletes the provider, the accounts that sign in through it and the sessions that came
 * through it, at once. Returns the people they belonged to, or undefined if there's no such
 * provider. Their users stay: a password or another provider may still be theirs.
 */
export async function deleteSsoProvider(
  db: Executor,
  providerId: string,
): Promise<string[] | undefined> {
  return db.transaction(async (tx) => {
    const deleted = await tx
      .delete(ssoProviders)
      .where(eq(ssoProviders.providerId, providerId))
      .returning({ id: ssoProviders.id });
    if (deleted.length === 0) return undefined;
    const linked = await tx
      .delete(accounts)
      .where(eq(accounts.providerId, providerId))
      .returning({ userId: accounts.userId });
    const ended = await endSsoProviderSessions(tx, providerId);
    return [...new Set([...linked.map((row) => row.userId), ...ended])];
  });
}

/**
 * Lets a provider that isn't on yet sign someone in until `until`: its organization's admin
 * testing it. False when there's no such provider, or it's on already.
 */
export async function startSsoProviderTest(
  db: Executor,
  providerId: string,
  until: Date,
): Promise<boolean> {
  const updated = await db
    .update(ssoProviders)
    .set({ testUntil: until })
    .where(and(eq(ssoProviders.providerId, providerId), eq(ssoProviders.disabled, true)))
    .returning({ id: ssoProviders.id });
  return updated.length > 0;
}

/** Turns a provider on, ending any test. */
export async function turnOnSsoProvider(db: Executor, providerId: string): Promise<boolean> {
  const updated = await db
    .update(ssoProviders)
    .set({
      disabled: false,
      testUntil: null,
      enabledAt: sql`coalesce(${ssoProviders.enabledAt}, now())`,
    })
    .where(eq(ssoProviders.providerId, providerId))
    .returning({ id: ssoProviders.id });
  return updated.length > 0;
}

/** Whether anyone has signed in through the provider: it has an account linked to it. */
export async function ssoProviderHasSignedIn(db: Executor, providerId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: accounts.id })
    .from(accounts)
    .where(eq(accounts.providerId, providerId))
    .limit(1);
  return row !== undefined;
}
