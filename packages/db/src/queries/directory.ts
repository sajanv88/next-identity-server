import { and, asc, count, eq, inArray, isNotNull, type SQL, sql } from "drizzle-orm";
import type { Executor } from "../executor";
import { organizationDomains } from "../schema/organizations";
import {
  scimConnectionBindings,
  scimGroupMembers,
  scimGroups,
  scimIdentityTombstones,
  scimManagedConnections,
  scimProjectionGrants,
  scimSubjects,
  scimUsers,
} from "../schema/scim";
import { users } from "../schema/users";
import { managedAt } from "./admin-users";

// The directory's checks look at an account as a write leaves it, so an organization's
// directory must hold only accounts it manages: once it loses a domain, the links to accounts
// there go, its deleted users' tombstones with them (a POST with the same externalId would
// link the account again), and so does the off it set on them. Callers run these in the
// transaction that changes the domains or deletes the organization.

/** Removes the organization's directory links to the accounts `accounts` (a filter on users) picks. */
async function unlink(db: Executor, organizationId: string, accounts: SQL): Promise<number> {
  const picked = db.select({ id: users.id }).from(users).where(accounts);
  const removed = await db
    .delete(scimUsers)
    .where(
      and(eq(scimUsers.provisioningDomainId, organizationId), inArray(scimUsers.userId, picked)),
    )
    .returning({ id: scimUsers.id });
  await db
    .delete(scimIdentityTombstones)
    .where(
      and(
        eq(scimIdentityTombstones.provisioningDomainId, organizationId),
        inArray(scimIdentityTombstones.userId, picked),
      ),
    );
  if (removed.length > 0) {
    await db
      .update(scimSubjects)
      .set({ profileSourceId: null, updatedAt: new Date() })
      .where(
        inArray(
          scimSubjects.profileSourceId,
          removed.map((row) => row.id),
        ),
      );
  }
  // Its say over them goes with the link: the off it set, whether or not a link was left (a
  // DELETE without an externalId leaves none). Another organization's off stays.
  await db
    .update(users)
    .set({ directoryOff: false, directoryOffBy: null })
    .where(and(eq(users.directoryOffBy, organizationId), inArray(users.id, picked)));
  return removed.length;
}

/**
 * Unlinks the organization's directory from every account it no longer manages (outside its
 * verified domains, or an admin's). The accounts themselves stay as they are.
 */
export async function unlinkUnmanagedDirectoryAccounts(
  db: Executor,
  organizationId: string,
): Promise<number> {
  const rows = await db
    .select({ domain: organizationDomains.domain })
    .from(organizationDomains)
    .where(
      and(
        eq(organizationDomains.organizationId, organizationId),
        isNotNull(organizationDomains.verifiedAt),
      ),
    );
  return unlink(db, organizationId, sql`not ${managedAt(rows.map((row) => row.domain))}`);
}

/** Removes a deleted organization's directory: its connections (and so its tokens) and every link. */
export async function deleteOrganizationDirectory(
  db: Executor,
  organizationId: string,
): Promise<void> {
  await db
    .delete(scimManagedConnections)
    .where(eq(scimManagedConnections.provisioningDomainId, organizationId));
  await db
    .delete(scimConnectionBindings)
    .where(eq(scimConnectionBindings.provisioningDomainId, organizationId));
  await unlink(db, organizationId, sql`true`);
  await db
    .delete(scimProjectionGrants)
    .where(eq(scimProjectionGrants.provisioningDomainId, organizationId));
  await db.delete(scimGroups).where(eq(scimGroups.provisioningDomainId, organizationId));
}

/** Whether the company's directory has the account off: deactivated or deleted there. */
export async function directoryHasAccountOff(db: Executor, userId: string): Promise<boolean> {
  const [row] = await db
    .select({ off: users.directoryOff })
    .from(users)
    .where(eq(users.id, userId));
  return row?.off === true;
}

/** A group an organization's directory pushed, for the platform to map to its roles. */
export type DirectoryGroup = {
  id: string;
  displayName: string;
  externalId: string | null;
  /** Its members the directory pushed, whether or not the organization still manages them. */
  members: number;
  createdAt: Date;
  updatedAt: Date;
};

function groupColumns() {
  return {
    id: scimGroups.id,
    displayName: scimGroups.displayName,
    externalId: scimGroups.externalId,
    members: sql<number>`(select count(*)::int from ${scimGroupMembers} where ${scimGroupMembers.groupId} = ${scimGroups.id})`,
    createdAt: scimGroups.createdAt,
    updatedAt: scimGroups.updatedAt,
  };
}

/** The organization's directory groups, by name, a page at a time (at most 100). */
export async function listDirectoryGroups(
  db: Executor,
  organizationId: string,
  { limit, offset = 0 }: { limit: number; offset?: number },
): Promise<DirectoryGroup[]> {
  return db
    .select(groupColumns())
    .from(scimGroups)
    .where(eq(scimGroups.provisioningDomainId, organizationId))
    .orderBy(asc(scimGroups.displayName), asc(scimGroups.id))
    .limit(Math.min(limit, 100))
    .offset(offset);
}

export async function countDirectoryGroups(db: Executor, organizationId: string): Promise<number> {
  const [row] = await db
    .select({ total: count() })
    .from(scimGroups)
    .where(eq(scimGroups.provisioningDomainId, organizationId));
  return row?.total ?? 0;
}

/** One of the organization's directory groups; another organization's is as good as none. */
export async function getDirectoryGroup(
  db: Executor,
  organizationId: string,
  groupId: string,
): Promise<DirectoryGroup | undefined> {
  const [row] = await db
    .select(groupColumns())
    .from(scimGroups)
    .where(and(eq(scimGroups.id, groupId), eq(scimGroups.provisioningDomainId, organizationId)));
  return row;
}

/** The organization's directory groups an account is in, by name. */
export async function listAccountDirectoryGroups(
  db: Executor,
  organizationId: string,
  userId: string,
): Promise<DirectoryGroup[]> {
  return db
    .selectDistinct(groupColumns())
    .from(scimGroups)
    .innerJoin(scimGroupMembers, eq(scimGroupMembers.groupId, scimGroups.id))
    .innerJoin(scimUsers, eq(scimUsers.id, scimGroupMembers.scimUserId))
    .where(
      and(
        eq(scimGroups.provisioningDomainId, organizationId),
        eq(scimUsers.provisioningDomainId, organizationId),
        eq(scimUsers.userId, userId),
      ),
    )
    .orderBy(asc(scimGroups.displayName), asc(scimGroups.id));
}

/** The account a directory's SCIM user is, as it is now: to see what an update changed. */
export async function directoryUserAccount(
  db: Executor,
  scimUserId: string,
): Promise<
  | { userId: string; organizationId: string; email: string; name: string; emailVerified: boolean }
  | undefined
> {
  const [row] = await db
    .select({
      userId: users.id,
      organizationId: scimUsers.provisioningDomainId,
      email: users.email,
      name: users.name,
      emailVerified: users.emailVerified,
    })
    .from(scimUsers)
    .innerJoin(users, eq(users.id, scimUsers.userId))
    .where(eq(scimUsers.id, scimUserId))
    .limit(1);
  return row;
}
