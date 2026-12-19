import {
  and,
  count,
  desc,
  eq,
  inArray,
  isNull,
  notInArray,
  TransactionRollbackError,
} from "drizzle-orm";
import type { Executor } from "../executor";
import { organizationDomains, organizations, ssoProviders } from "../schema";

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
  const rows = await db
    .select({ domain: organizationDomains.domain, verifiedAt: organizationDomains.verifiedAt })
    .from(organizationDomains)
    .where(eq(organizationDomains.organizationId, organizationId))
    .orderBy(organizationDomains.domain);
  if (rows.length === 0) return;
  const verified = rows.filter((row) => row.verifiedAt !== null).map((row) => row.domain);
  const domains = verified.length > 0 ? verified : rows.map((row) => row.domain);
  await db
    .update(ssoProviders)
    .set({ domain: domains.join(","), domainVerified: verified.length > 0 })
    .where(eq(ssoProviders.organizationId, organizationId));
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
  rows: { id: string; name: string; createdByClient: string | null; createdAt: Date }[],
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
  const deleted = await db
    .delete(organizations)
    .where(and(eq(organizations.id, id), isNull(organizations.createdByClient)))
    .returning({ id: organizations.id });
  return deleted.length > 0;
}
