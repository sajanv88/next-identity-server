import { and, eq, exists, inArray, isNotNull, type SQL, sql } from "drizzle-orm";
import type { Executor } from "../executor";
import { organizationDomains } from "../schema/organizations";
import {
  scimConnectionBindings,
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
// link the account again).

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
  await unlink(db, organizationId, sql`true`);
  await db
    .delete(scimProjectionGrants)
    .where(eq(scimProjectionGrants.provisioningDomainId, organizationId));
  await db.delete(scimGroups).where(eq(scimGroups.provisioningDomainId, organizationId));
  await db
    .delete(scimConnectionBindings)
    .where(eq(scimConnectionBindings.provisioningDomainId, organizationId));
  await db
    .delete(scimManagedConnections)
    .where(eq(scimManagedConnections.provisioningDomainId, organizationId));
}

/**
 * Whether a company's directory has the account off: a directory had it, deleted or
 * deactivated it there, and none has it active.
 */
export async function directoryHasAccountOff(db: Executor, userId: string): Promise<boolean> {
  const active = db
    .select({ id: scimUsers.id })
    .from(scimUsers)
    .where(and(eq(scimUsers.userId, userId), eq(scimUsers.active, true)));
  const linked = db
    .select({ id: scimUsers.id })
    .from(scimUsers)
    .where(eq(scimUsers.userId, userId));
  const deleted = db
    .select({ id: scimIdentityTombstones.id })
    .from(scimIdentityTombstones)
    .where(eq(scimIdentityTombstones.userId, userId));
  const [row] = await db
    .select({
      off: sql<boolean>`(not ${exists(active)} and (${exists(linked)} or ${exists(deleted)}))`,
    })
    .from(users)
    .where(eq(users.id, userId));
  return row?.off === true;
}
