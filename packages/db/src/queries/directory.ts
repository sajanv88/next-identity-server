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
// link the account again), and so does its `directoryOff` on them. Callers run these in the
// transaction that changes the domains or deletes the organization.

/** Removes the organization's directory links to the accounts `accounts` (a filter on users) picks. */
async function unlink(db: Executor, organizationId: string, accounts: SQL): Promise<number> {
  const picked = db.select({ id: users.id }).from(users).where(accounts);
  const removed = await db
    .delete(scimUsers)
    .where(
      and(eq(scimUsers.provisioningDomainId, organizationId), inArray(scimUsers.userId, picked)),
    )
    .returning({ id: scimUsers.id, userId: scimUsers.userId });
  const forgotten = await db
    .delete(scimIdentityTombstones)
    .where(
      and(
        eq(scimIdentityTombstones.provisioningDomainId, organizationId),
        inArray(scimIdentityTombstones.userId, picked),
      ),
    )
    .returning({ userId: scimIdentityTombstones.userId });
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
  // Its say over them goes with the link. Directory sync links an account to one organization's
  // directory only, so nothing is left and the flag clears; should another's link remain anyway,
  // its off stays (never turned on here: turning someone off is reconcileUser's, with its effects).
  const released = [...new Set([...removed, ...forgotten].map((row) => row.userId))];
  if (released.length > 0) {
    const left = (active: boolean | undefined) =>
      exists(
        db
          .select({ id: scimUsers.id })
          .from(scimUsers)
          .where(
            and(
              eq(scimUsers.userId, users.id),
              active === undefined ? undefined : eq(scimUsers.active, active),
            ),
          ),
      );
    const tombstoned = exists(
      db
        .select({ id: scimIdentityTombstones.id })
        .from(scimIdentityTombstones)
        .where(eq(scimIdentityTombstones.userId, users.id)),
    );
    await db
      .update(users)
      .set({
        directoryOff: sql`(${users.directoryOff} and not ${left(true)} and (${left(undefined)} or ${tombstoned}))`,
      })
      .where(inArray(users.id, released));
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
