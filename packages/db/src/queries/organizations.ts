import {
  and,
  count,
  desc,
  eq,
  ilike,
  inArray,
  isNotNull,
  isNull,
  ne,
  notInArray,
  or,
  type SQL,
  sql,
  TransactionRollbackError,
} from "drizzle-orm";
import type { Executor } from "../executor";
import {
  accounts,
  type OrganizationActionKind,
  organizationActions,
  organizationDomains,
  organizationSettings,
  organizations,
  sessions,
  ssoProviders,
  users,
} from "../schema";
import { deleteOrganizationDirectory, unlinkUnmanagedDirectoryAccounts } from "./directory";
import { emailInSsoDomains } from "./sso-providers";

// Organizations: a customer company's identity side (its name, the email domains it proved it
// owns, its SSO providers). Members and roles are the platform's, never here. A provider's own
// `domain` and `domain_verified` columns are copies of its organization's domains, which the
// SSO plugin checks at sign-in, so every change to the domains goes through `syncProviders`.

export type OrganizationDomainState = {
  domain: string;
  verified: boolean;
  /** The provider whose old record format still proves it, for a domain verified before. */
  legacyProviderId: string | null;
};

export type OrganizationSummary = {
  id: string;
  name: string;
  /** The service that made it (the platform); null when it was made here with a provider. */
  createdByClient: string | null;
  /** Its managed accounts must sign in through its SSO (while it has an enabled provider). */
  requireSso: boolean;
  /** Its managed accounts must have two-factor on, unless they sign in through its SSO. */
  requireTwoFactor: boolean;
  domains: OrganizationDomainState[];
  providers: { providerId: string; name: string; disabled: boolean }[];
  createdAt: Date;
};

/** Domains that another organization (not `except`) already claims. */
export async function claimedDomains(
  db: Executor,
  domains: readonly string[],
  except?: string,
): Promise<string[]> {
  if (domains.length === 0) return [];
  const rows = await db
    .select({
      domain: organizationDomains.domain,
      organizationId: organizationDomains.organizationId,
    })
    .from(organizationDomains)
    .where(inArray(organizationDomains.domain, [...domains]));
  return rows.filter((row) => row.organizationId !== except).map((row) => row.domain);
}

/**
 * Copies the organization's domains to its providers, as the SSO plugin reads them: the verified
 * ones when there are any (so a domain added later signs nobody in until it's proven), else all
 * of them, unverified.
 */
async function syncProviders(db: Executor, organizationId: string): Promise<void> {
  const [organization] = await db
    .select({ requireSso: organizations.requireSso })
    .from(organizations)
    .where(eq(organizations.id, organizationId));
  const rows = await db
    .select({ domain: organizationDomains.domain, verifiedAt: organizationDomains.verifiedAt })
    .from(organizationDomains)
    .where(eq(organizationDomains.organizationId, organizationId))
    .orderBy(organizationDomains.domain);
  const verified = rows.filter((row) => row.verifiedAt !== null).map((row) => row.domain);
  const domains = verified.length > 0 ? verified : rows.map((row) => row.domain);
  await db
    .update(ssoProviders)
    .set({
      enforced: organization?.requireSso ?? false,
      // With no domains at all, a provider keeps its last ones (the plugin needs a value), but
      // they're no longer proven: nothing signs in through it.
      ...(rows.length > 0
        ? { domain: domains.join(","), domainVerified: verified.length > 0 }
        : { domainVerified: false }),
    })
    .where(eq(ssoProviders.organizationId, organizationId));
}

/**
 * Whether its managed accounts must sign in through its SSO. Copied to its providers, which
 * the session policy reads. False when there's no such organization.
 */
export async function setOrganizationRequireSso(
  db: Executor,
  organizationId: string,
  requireSso: boolean,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const updated = await tx
      .update(organizations)
      .set({ requireSso, updatedAt: new Date() })
      .where(eq(organizations.id, organizationId))
      .returning({ id: organizations.id });
    if (updated.length === 0) return false;
    await syncProviders(tx, organizationId);
    return true;
  });
}

/** False when there's no such organization. */
export async function setOrganizationRequireTwoFactor(
  db: Executor,
  organizationId: string,
  requireTwoFactor: boolean,
): Promise<boolean> {
  const updated = await db
    .update(organizations)
    .set({ requireTwoFactor, updatedAt: new Date() })
    .where(eq(organizations.id, organizationId))
    .returning({ id: organizations.id });
  return updated.length > 0;
}

/** The verified domains of the organizations that require two-factor of their managed accounts. */
export async function twoFactorRequiredDomains(db: Executor): Promise<string[]> {
  const rows = await db
    .select({ domain: organizationDomains.domain })
    .from(organizationDomains)
    .innerJoin(organizations, eq(organizations.id, organizationDomains.organizationId))
    .where(
      and(eq(organizations.requireTwoFactor, true), isNotNull(organizationDomains.verifiedAt)),
    );
  return rows.map((row) => row.domain);
}

/**
 * A new organization with its domains, none verified. Refused when another organization already
 * claims one of the domains: the unique index decides, so two at once can't both have it.
 */
export async function createOrganization(
  db: Executor,
  input: { id?: string; name: string; createdByClient?: string | null; domains: readonly string[] },
): Promise<{ status: "created"; id: string } | { status: "domain-taken"; domains: string[] }> {
  const taken = await claimedDomains(db, input.domains);
  if (taken.length > 0) return { status: "domain-taken", domains: taken };
  return db
    .transaction(async (tx) => {
      const [made] = await tx
        .insert(organizations)
        .values({
          ...(input.id ? { id: input.id } : {}),
          name: input.name,
          createdByClient: input.createdByClient ?? null,
        })
        .returning({ id: organizations.id });
      if (!made) throw new Error("organization not created");
      const domains = [...new Set(input.domains)];
      const inserted =
        domains.length === 0
          ? []
          : await tx
              .insert(organizationDomains)
              .values(domains.map((domain) => ({ organizationId: made.id, domain })))
              .onConflictDoNothing()
              .returning({ domain: organizationDomains.domain });
      if (inserted.length < domains.length) {
        tx.rollback();
      }
      return { status: "created" as const, id: made.id };
    })
    .catch(async (error: unknown) => {
      if (error instanceof TransactionRollbackError) {
        return {
          status: "domain-taken" as const,
          domains: await claimedDomains(db, input.domains),
        };
      }
      throw error;
    });
}

export type NewOrganizationSsoProvider = {
  providerId: string;
  issuer: string;
  name: string;
  /** As the SSO plugin's registration writes them: JSON text, one of the two. */
  oidcConfig: string | null;
  samlConfig: string | null;
};

/**
 * A provider for an organization that exists, added from its setup link rather than through
 * the SSO plugin (which only admins may call): off until it's tested and turned on, with the
 * organization's domains and require_sso copied to it. "taken" when the id is someone's.
 */
export async function addOrganizationSsoProvider(
  db: Executor,
  organizationId: string,
  provider: NewOrganizationSsoProvider,
): Promise<"added" | "taken"> {
  return db.transaction(async (tx) => {
    const [taken] = await tx
      .select({ id: ssoProviders.id })
      .from(ssoProviders)
      .where(eq(ssoProviders.providerId, provider.providerId));
    // Accounts left under the id (another sign-in's) would become this provider's.
    const [used] = await tx
      .select({ id: accounts.id })
      .from(accounts)
      .where(eq(accounts.providerId, provider.providerId))
      .limit(1);
    if (taken || used) return "taken";
    await tx.insert(ssoProviders).values({
      ...provider,
      domain: "",
      domainVerified: false,
      organizationId,
      disabled: true,
      addedFromSetup: true,
    });
    await syncProviders(tx, organizationId);
    return "added";
  });
}

/** Ties a provider to its organization, and copies the organization's domains to it. */
export async function linkSsoProvider(
  db: Executor,
  providerId: string,
  organizationId: string,
): Promise<boolean> {
  const updated = await db
    .update(ssoProviders)
    .set({ organizationId })
    .where(eq(ssoProviders.providerId, providerId))
    .returning({ id: ssoProviders.id });
  if (updated.length === 0) return false;
  await syncProviders(db, organizationId);
  return true;
}

/** The organization a provider signs in for. */
export async function organizationOfProvider(
  db: Executor,
  providerId: string,
): Promise<string | undefined> {
  const [row] = await db
    .select({ organizationId: ssoProviders.organizationId })
    .from(ssoProviders)
    .where(eq(ssoProviders.providerId, providerId));
  return row?.organizationId ?? undefined;
}

async function domainsOf(db: Executor, ids: readonly string[]) {
  if (ids.length === 0) return new Map<string, OrganizationDomainState[]>();
  const rows = await db
    .select({
      organizationId: organizationDomains.organizationId,
      domain: organizationDomains.domain,
      verifiedAt: organizationDomains.verifiedAt,
      legacyProviderId: organizationDomains.legacyProviderId,
    })
    .from(organizationDomains)
    .where(inArray(organizationDomains.organizationId, [...ids]))
    .orderBy(organizationDomains.domain);
  const byOrganization = new Map<string, OrganizationDomainState[]>();
  for (const row of rows) {
    const list = byOrganization.get(row.organizationId) ?? [];
    list.push({
      domain: row.domain,
      verified: row.verifiedAt !== null,
      legacyProviderId: row.legacyProviderId,
    });
    byOrganization.set(row.organizationId, list);
  }
  return byOrganization;
}

async function providersOf(db: Executor, ids: readonly string[]) {
  if (ids.length === 0) return new Map<string, OrganizationSummary["providers"]>();
  const rows = await db
    .select({
      organizationId: ssoProviders.organizationId,
      providerId: ssoProviders.providerId,
      name: ssoProviders.name,
      disabled: ssoProviders.disabled,
    })
    .from(ssoProviders)
    .where(inArray(ssoProviders.organizationId, [...ids]))
    .orderBy(ssoProviders.name);
  const byOrganization = new Map<string, OrganizationSummary["providers"]>();
  for (const { organizationId, ...provider } of rows) {
    if (!organizationId) continue;
    const list = byOrganization.get(organizationId) ?? [];
    list.push(provider);
    byOrganization.set(organizationId, list);
  }
  return byOrganization;
}

async function summaries(
  db: Executor,
  rows: {
    id: string;
    name: string;
    createdByClient: string | null;
    requireSso: boolean;
    requireTwoFactor: boolean;
    createdAt: Date;
  }[],
): Promise<OrganizationSummary[]> {
  const ids = rows.map((row) => row.id);
  const [domains, providers] = await Promise.all([domainsOf(db, ids), providersOf(db, ids)]);
  return rows.map((row) => ({
    ...row,
    domains: domains.get(row.id) ?? [],
    providers: providers.get(row.id) ?? [],
  }));
}

const summaryColumns = {
  id: organizations.id,
  name: organizations.name,
  createdByClient: organizations.createdByClient,
  requireSso: organizations.requireSso,
  requireTwoFactor: organizations.requireTwoFactor,
  createdAt: organizations.createdAt,
};

/** Organizations, newest first, with their domains and providers. */
export async function listOrganizations(
  db: Executor,
  options: { limit?: number; offset?: number } = {},
): Promise<OrganizationSummary[]> {
  const rows = await db
    .select(summaryColumns)
    .from(organizations)
    .orderBy(desc(organizations.createdAt), desc(organizations.id))
    .limit(Math.min(options.limit ?? 50, 100))
    .offset(options.offset ?? 0);
  return summaries(db, rows);
}

export async function countOrganizations(db: Executor): Promise<number> {
  const [row] = await db.select({ total: count() }).from(organizations);
  return row?.total ?? 0;
}

/**
 * Whether an organization ever had this id: its history outlives it. A deleted one's id isn't
 * given out again, or a DNS record left from it would prove its domains for a new owner.
 */
export async function organizationIdUsedBefore(db: Executor, id: string): Promise<boolean> {
  const [row] = await db
    .select({ id: organizationActions.id })
    .from(organizationActions)
    .where(eq(organizationActions.organizationId, id))
    .limit(1);
  return row !== undefined;
}

/** A LIKE pattern for addresses that end with `suffix`, with LIKE's own wildcards taken literally. */
function endingWith(suffix: string): string {
  return `%${suffix.replace(/[\\%_]/g, (c) => `\\${c}`)}`;
}

/**
 * The sessions of the organization's managed accounts (at its verified domains, never an
 * admin's) that its policies don't allow any more: any but a company sign-in while it requires
 * SSO and has a provider on, and any but a company sign-in or a passkey's (`mfa`) for someone
 * without two-factor while it requires two-factor. For ending them once a policy tightens; a new
 * session is refused or held at sign-in already.
 */
export async function sessionsOutsideOrganizationPolicy(
  db: Executor,
  organizationId: string,
): Promise<{ token: string; userId: string }[]> {
  const organization = await getOrganization(db, organizationId);
  if (!organization) return [];
  const domains = organization.domains.filter((d) => d.verified).map((d) => d.domain);
  const ssoRequired =
    organization.requireSso && organization.providers.some((provider) => !provider.disabled);
  const policies: SQL[] = [
    ...(ssoRequired ? [sql`true`] : []),
    ...(organization.requireTwoFactor
      ? [
          sql`(${users.twoFactorEnabled} = false and ' ' || coalesce(${sessions.authMethods}, '') || ' ' not like '% mfa %')`,
        ]
      : []),
  ];
  if (domains.length === 0 || policies.length === 0) return [];
  return db
    .select({ token: sessions.token, userId: sessions.userId })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(
      and(
        isNull(sessions.ssoProviderId),
        sql`${users.role} is distinct from 'admin'`,
        or(
          ...domains.flatMap((domain) => [
            ilike(users.email, endingWith(`@${domain}`)),
            ilike(users.email, endingWith(`.${domain}`)),
          ]),
        ),
        or(...policies),
      ),
    );
}

export async function getOrganization(
  db: Executor,
  id: string,
): Promise<OrganizationSummary | undefined> {
  const rows = await db.select(summaryColumns).from(organizations).where(eq(organizations.id, id));
  const [found] = await summaries(db, rows);
  return found;
}

/**
 * Makes the organization's domains these: a domain it keeps stays verified, a new one starts
 * unverified, a removed one goes. Refused when another organization claims a new one.
 */
export async function setOrganizationDomains(
  db: Executor,
  organizationId: string,
  domains: readonly string[],
): Promise<"updated" | "not-found" | "domain-taken"> {
  const wanted = [...new Set(domains)];
  if ((await claimedDomains(db, wanted, organizationId)).length > 0) return "domain-taken";
  return db
    .transaction(async (tx) => {
      const [organization] = await tx
        .select({ id: organizations.id })
        .from(organizations)
        .where(eq(organizations.id, organizationId));
      if (!organization) return "not-found" as const;
      await tx
        .delete(organizationDomains)
        .where(
          and(
            eq(organizationDomains.organizationId, organizationId),
            wanted.length > 0 ? notInArray(organizationDomains.domain, wanted) : undefined,
          ),
        );
      if (wanted.length > 0) {
        await tx
          .insert(organizationDomains)
          .values(wanted.map((domain) => ({ organizationId, domain })))
          .onConflictDoNothing();
        const [mine] = await tx
          .select({ total: count() })
          .from(organizationDomains)
          .where(
            and(
              eq(organizationDomains.organizationId, organizationId),
              inArray(organizationDomains.domain, wanted),
            ),
          );
        // One went to another organization between the check and the insert.
        if ((mine?.total ?? 0) < wanted.length) tx.rollback();
      }
      await syncProviders(tx, organizationId);
      await unlinkUnmanagedDirectoryAccounts(tx, organizationId);
      return "updated" as const;
    })
    .catch((error: unknown) => {
      if (error instanceof TransactionRollbackError) return "domain-taken" as const;
      throw error;
    });
}

/** Marks these domains verified, if they're still the organization's and weren't already. */
export async function markOrganizationDomainsVerified(
  db: Executor,
  organizationId: string,
  domains: readonly string[],
): Promise<number> {
  if (domains.length === 0) return 0;
  const marked = await db
    .update(organizationDomains)
    .set({ verifiedAt: new Date() })
    .where(
      and(
        eq(organizationDomains.organizationId, organizationId),
        inArray(organizationDomains.domain, [...domains]),
        isNull(organizationDomains.verifiedAt),
      ),
    )
    .returning({ id: organizationDomains.id });
  await syncProviders(db, organizationId);
  return marked.length;
}

/**
 * Deletes an organization that was made here for one provider, once no provider is left in it,
 * so its domains are free again. The platform's organizations are left alone.
 */
export async function deleteOrphanOrganization(db: Executor, id: string): Promise<boolean> {
  const [provider] = await db
    .select({ id: ssoProviders.id })
    .from(ssoProviders)
    .where(eq(ssoProviders.organizationId, id))
    .limit(1);
  if (provider) return false;
  return db.transaction(async (tx) => {
    const deleted = await tx
      .delete(organizations)
      .where(and(eq(organizations.id, id), isNull(organizations.createdByClient)))
      .returning({ id: organizations.id });
    if (deleted.length === 0) return false;
    await deleteOrganizationDirectory(tx, id);
    return true;
  });
}

/** The organization that manages this address: one of its verified domains, or below one. */
export async function organizationManagingEmail(
  db: Executor,
  email: string,
): Promise<{ id: string; name: string } | undefined> {
  const rows = await db
    .select({
      id: organizations.id,
      name: organizations.name,
      domain: organizationDomains.domain,
    })
    .from(organizationDomains)
    .innerJoin(organizations, eq(organizations.id, organizationDomains.organizationId))
    .where(isNotNull(organizationDomains.verifiedAt));
  const found = rows.find((row) => emailInSsoDomains(email, [row.domain]));
  return found && { id: found.id, name: found.name };
}

/** The domains it has proven, sorted: what makes an account one it manages. */
export async function verifiedDomainsOf(db: Executor, organizationId: string): Promise<string[]> {
  const rows = await db
    .select({ domain: organizationDomains.domain })
    .from(organizationDomains)
    .where(
      and(
        eq(organizationDomains.organizationId, organizationId),
        isNotNull(organizationDomains.verifiedAt),
      ),
    )
    .orderBy(organizationDomains.domain);
  return rows.map((row) => row.domain);
}

export async function renameOrganization(db: Executor, id: string, name: string): Promise<boolean> {
  const updated = await db
    .update(organizations)
    .set({ name })
    .where(eq(organizations.id, id))
    .returning({ id: organizations.id });
  return updated.length > 0;
}

/**
 * Deletes the organization and its domains. Refused while a provider still signs in for it:
 * deleting a provider also deletes its accounts and ends its sessions, which the caller does
 * first (features/sso-admin's deleteSsoProvider), so nothing goes without that.
 */
export async function deleteOrganization(
  db: Executor,
  id: string,
): Promise<"deleted" | "not-found" | "has-providers"> {
  const [provider] = await db
    .select({ id: ssoProviders.id })
    .from(ssoProviders)
    .where(eq(ssoProviders.organizationId, id))
    .limit(1);
  if (provider) return "has-providers";
  return db.transaction(async (tx) => {
    const deleted = await tx
      .delete(organizations)
      .where(eq(organizations.id, id))
      .returning({ id: organizations.id });
    if (deleted.length === 0) return "not-found" as const;
    await deleteOrganizationDirectory(tx, id);
    return "deleted" as const;
  });
}

/** Takes one domain off the organization, verified or not, and off its providers' copy. */
export async function removeOrganizationDomain(
  db: Executor,
  organizationId: string,
  domain: string,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const removed = await tx
      .delete(organizationDomains)
      .where(
        and(
          eq(organizationDomains.organizationId, organizationId),
          eq(organizationDomains.domain, domain),
        ),
      )
      .returning({ id: organizationDomains.id });
    // Also when it was already gone: a retry finishes what a failed run left.
    await unlinkUnmanagedDirectoryAccounts(tx, organizationId);
    if (removed.length === 0) return false;
    const [left] = await tx
      .select({ total: count() })
      .from(organizationDomains)
      .where(eq(organizationDomains.organizationId, organizationId));
    if ((left?.total ?? 0) > 0) {
      await syncProviders(tx, organizationId);
    } else {
      // No domain left: its providers sign nobody in until it has one again.
      await tx
        .update(ssoProviders)
        .set({ domainVerified: false })
        .where(eq(ssoProviders.organizationId, organizationId));
    }
    return true;
  });
}

export type NewOrganizationAction = {
  organizationId: string;
  action: OrganizationActionKind;
  actor: { userId: string; clientId?: undefined } | { clientId: string; userId?: undefined };
  actingUser?: string | undefined;
  /** Fixed words, domain names and client ids only. */
  detail?: string | undefined;
};

export async function recordOrganizationAction(
  db: Executor,
  { organizationId, action, actor, actingUser, detail }: NewOrganizationAction,
): Promise<void> {
  await db.insert(organizationActions).values({
    organizationId,
    action,
    actorUserId: actor.userId ?? null,
    actorClientId: actor.clientId ?? null,
    actingUser: actingUser ?? null,
    detail: detail ?? null,
  });
}

export type OrganizationActionEntry = {
  id: string;
  action: OrganizationActionKind;
  detail: string | null;
  actorName: string | null;
  actorClientId: string | null;
  actingUser: string | null;
  createdAt: Date;
};

/** What was done to the organization, newest first (at most 100). */
export async function listOrganizationActions(
  db: Executor,
  organizationId: string,
  limit = 20,
): Promise<OrganizationActionEntry[]> {
  return db
    .select({
      id: organizationActions.id,
      action: organizationActions.action,
      detail: organizationActions.detail,
      actorName: users.name,
      actorClientId: organizationActions.actorClientId,
      actingUser: organizationActions.actingUser,
      createdAt: organizationActions.createdAt,
    })
    .from(organizationActions)
    .leftJoin(users, eq(users.id, organizationActions.actorUserId))
    .where(eq(organizationActions.organizationId, organizationId))
    .orderBy(desc(organizationActions.createdAt), desc(organizationActions.id))
    .limit(Math.min(limit, 100));
}

/** The platform's client id, as an admin chose it; null while none is. */
export async function getPlatformClientId(db: Executor): Promise<string | null> {
  const [row] = await db
    .select({ platformClientId: organizationSettings.platformClientId })
    .from(organizationSettings)
    .limit(1);
  return row?.platformClientId ?? null;
}

/** How many organizations the platform made, whichever client it used. */
export async function countPlatformOrganizations(db: Executor): Promise<number> {
  const [row] = await db
    .select({ total: count() })
    .from(organizations)
    .where(isNotNull(organizations.createdByClient));
  return row?.total ?? 0;
}

/**
 * Makes `clientId` the platform, or none. The platform's organizations go with it: each one a
 * client made moves to the new client, and the move is in its history (the old client as the
 * detail), so the platform keeps its organizations when it changes its credentials.
 */
export async function setPlatformClient(
  db: Executor,
  { clientId, updatedBy }: { clientId: string | null; updatedBy: string },
): Promise<{ moved: number }> {
  return db.transaction(async (tx) => {
    await tx
      .insert(organizationSettings)
      .values({ id: 1, platformClientId: clientId, updatedBy })
      .onConflictDoUpdate({
        target: organizationSettings.id,
        set: { platformClientId: clientId, updatedBy, updatedAt: new Date() },
      });
    if (clientId === null) return { moved: 0 };
    const moving = await tx
      .select({ id: organizations.id, from: organizations.createdByClient })
      .from(organizations)
      .where(
        and(isNotNull(organizations.createdByClient), ne(organizations.createdByClient, clientId)),
      );
    if (moving.length === 0) return { moved: 0 };
    await tx
      .update(organizations)
      .set({ createdByClient: clientId, updatedAt: new Date() })
      .where(
        inArray(
          organizations.id,
          moving.map(({ id }) => id),
        ),
      );
    await tx.insert(organizationActions).values(
      moving.map(({ id, from }) => ({
        organizationId: id,
        action: "organization.platform_change" as const,
        actorUserId: updatedBy,
        detail: from,
      })),
    );
    return { moved: moving.length };
  });
}

/**
 * Whether a provider still waits for its setup: added from a setup link (marked so when it was
 * added), still off, and never turned on. Only then may the setup page test it or turn it on; one that
 * was on and is off now was turned off by this server's admins, and stays theirs.
 */
export async function ssoProviderAwaitsSetup(db: Executor, providerId: string): Promise<boolean> {
  const [provider] = await db
    .select({
      addedFromSetup: ssoProviders.addedFromSetup,
      disabled: ssoProviders.disabled,
      enabledAt: ssoProviders.enabledAt,
    })
    .from(ssoProviders)
    .where(eq(ssoProviders.providerId, providerId));
  return provider?.addedFromSetup === true && provider.disabled && provider.enabledAt === null;
}

export type OrganizationSignIn = {
  id: string;
  name: string;
  /** Enabled, with a verified domain. */
  provider?: { providerId: string; name: string } | undefined;
};

export async function organizationForSignIn(
  db: Executor,
  id: string,
): Promise<OrganizationSignIn | undefined> {
  const [organization] = await db
    .select({ id: organizations.id, name: organizations.name })
    .from(organizations)
    .where(eq(organizations.id, id));
  if (!organization) return undefined;
  const [provider] = await db
    .select({ providerId: ssoProviders.providerId, name: ssoProviders.name })
    .from(ssoProviders)
    .where(
      and(
        eq(ssoProviders.organizationId, id),
        eq(ssoProviders.disabled, false),
        eq(ssoProviders.domainVerified, true),
      ),
    )
    .orderBy(ssoProviders.createdAt)
    .limit(1);
  return { ...organization, provider };
}

/** Every organization, by name: what a webhook can be limited to. */
export async function organizationChoices(db: Executor): Promise<{ id: string; name: string }[]> {
  return db
    .select({ id: organizations.id, name: organizations.name })
    .from(organizations)
    .orderBy(organizations.name, organizations.id);
}
