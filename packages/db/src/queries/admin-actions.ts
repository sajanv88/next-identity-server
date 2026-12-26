import { and, desc, eq } from "drizzle-orm";
import type { Executor } from "../executor";
import { type AdminAction, type AdminActionKind, adminActions } from "../schema/admin-actions";
import { users } from "../schema/users";

// The audit log of admin actions on accounts. Rows are only ever added.

/**
 * Who acted: an admin on the admin pages, a service with its client ID, or an admin approving
 * a service's request (the management API), which records both.
 */
export type AdminActor =
  | { userId: string; clientId?: undefined }
  | { clientId: string; userId?: undefined }
  | { userId: string; clientId: string };

export type NewAdminAction = {
  action: AdminActionKind;
  targetUserId: string;
  actor: AdminActor;
  /** A fixed word or an ISO date, never text someone typed. */
  detail?: string | undefined;
  /** The organization a service acted for, through the organization API. */
  organizationId?: string | undefined;
  /** The platform's own user who asked, as the platform said. */
  actingUser?: string | undefined;
};

export async function recordAdminAction(
  db: Executor,
  { action, targetUserId, actor, detail, organizationId, actingUser }: NewAdminAction,
): Promise<void> {
  await db.insert(adminActions).values({
    action,
    targetUserId,
    actorUserId: actor.userId ?? null,
    actorClientId: actor.clientId ?? null,
    detail: detail ?? null,
    organizationId: organizationId ?? null,
    actingUser: actingUser ?? null,
  });
}

/** An entry of a user's history, with the acting admin's name if they still exist. */
export type AdminActionEntry = Pick<
  AdminAction,
  "id" | "action" | "detail" | "createdAt" | "actorUserId" | "actorClientId" | "byDirectory"
> & { actorName: string | null };

/** What admins did to this user, newest first (at most 100). */
export async function listAdminActions(
  db: Executor,
  targetUserId: string,
  limit = 20,
): Promise<AdminActionEntry[]> {
  return db
    .select({
      id: adminActions.id,
      action: adminActions.action,
      detail: adminActions.detail,
      createdAt: adminActions.createdAt,
      actorUserId: adminActions.actorUserId,
      actorClientId: adminActions.actorClientId,
      byDirectory: adminActions.byDirectory,
      actorName: users.name,
    })
    .from(adminActions)
    .leftJoin(users, eq(users.id, adminActions.actorUserId))
    .where(eq(adminActions.targetUserId, targetUserId))
    .orderBy(desc(adminActions.createdAt), desc(adminActions.id))
    .limit(Math.min(limit, 100));
}

/** The latest time this action was done to this user, and by whom; undefined if never. */
export async function latestAdminAction(
  db: Executor,
  targetUserId: string,
  action: AdminActionKind,
  options: { exceptDirectory?: boolean } = {},
): Promise<
  | Pick<
      AdminAction,
      "actorUserId" | "actorClientId" | "organizationId" | "byDirectory" | "detail" | "createdAt"
    >
  | undefined
> {
  const [row] = await db
    .select({
      actorUserId: adminActions.actorUserId,
      actorClientId: adminActions.actorClientId,
      organizationId: adminActions.organizationId,
      byDirectory: adminActions.byDirectory,
      detail: adminActions.detail,
      createdAt: adminActions.createdAt,
    })
    .from(adminActions)
    .where(
      and(
        eq(adminActions.targetUserId, targetUserId),
        eq(adminActions.action, action),
        options.exceptDirectory ? eq(adminActions.byDirectory, false) : undefined,
      ),
    )
    .orderBy(desc(adminActions.createdAt), desc(adminActions.id))
    .limit(1);
  return row;
}
