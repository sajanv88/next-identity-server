import { and, count, desc, eq, gt, gte, inArray, lte, ne, type SQL, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Executor } from "../executor";
import {
  type ManagementRequest,
  type ManagementRequestAction,
  type ManagementRequestStatus,
  managementRequests,
} from "../schema/management-requests";
import { oauthClients } from "../schema/oauth-clients";
import { users } from "../schema/users";

// The management API's requests: a service asks, an admin decides. These only record; what an
// approval does to the account is the auth server's (through Better Auth's admin endpoints).

export type NewManagementRequest = {
  action: ManagementRequestAction;
  targetUserId: string;
  clientId: string;
  disableUntil?: Date | undefined;
  reason?: string | undefined;
  expiresAt: Date;
};

/** Marks pending requests whose time is up as expired. Returns how many. */
export async function expireManagementRequests(db: Executor, now = new Date()): Promise<number> {
  const expired = await db
    .update(managementRequests)
    .set({ status: "expired" })
    .where(and(eq(managementRequests.status, "pending"), lte(managementRequests.expiresAt, now)))
    .returning({ id: managementRequests.id });
  return expired.length;
}

/**
 * Files a request, or returns the one this service already has waiting for the same action on
 * the same account (`created: false`), unchanged.
 */
export async function createManagementRequest(
  db: Executor,
  request: NewManagementRequest,
  now = new Date(),
): Promise<{ request: ManagementRequest; created: boolean }> {
  await expireManagementRequests(db, now);
  const [created] = await db
    .insert(managementRequests)
    .values({
      action: request.action,
      targetUserId: request.targetUserId,
      clientId: request.clientId,
      disableUntil: request.disableUntil ?? null,
      reason: request.reason ?? null,
      expiresAt: request.expiresAt,
    })
    .onConflictDoNothing({
      target: [
        managementRequests.clientId,
        managementRequests.action,
        managementRequests.targetUserId,
      ],
      where: sql`${managementRequests.status} = 'pending'`,
    })
    .returning();
  if (created) return { request: created, created: true };
  const [existing] = await db
    .select()
    .from(managementRequests)
    .where(
      and(
        eq(managementRequests.clientId, request.clientId),
        eq(managementRequests.action, request.action),
        eq(managementRequests.targetUserId, request.targetUserId),
        eq(managementRequests.status, "pending"),
      ),
    )
    .limit(1);
  if (!existing) throw new Error("management request: neither created nor found");
  return { request: existing, created: false };
}

/** How many requests are waiting: in all, or from one service, or about one account. */
export async function countPendingManagementRequests(
  db: Executor,
  filter: { clientId?: string; targetUserId?: string } = {},
  now = new Date(),
): Promise<number> {
  const [row] = await db
    .select({ value: count() })
    .from(managementRequests)
    .where(
      and(
        eq(managementRequests.status, "pending"),
        gt(managementRequests.expiresAt, now),
        filter.clientId ? eq(managementRequests.clientId, filter.clientId) : undefined,
        filter.targetUserId ? eq(managementRequests.targetUserId, filter.targetUserId) : undefined,
      ),
    );
  return row?.value ?? 0;
}

/** Whether this service filed any request but `exceptId` since `since`. */
export async function filedRecently(
  db: Executor,
  { clientId, since, exceptId }: { clientId: string; since: Date; exceptId: string },
): Promise<boolean> {
  const [row] = await db
    .select({ id: managementRequests.id })
    .from(managementRequests)
    .where(
      and(
        eq(managementRequests.clientId, clientId),
        gte(managementRequests.createdAt, since),
        ne(managementRequests.id, exceptId),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/** A request, with whom it's about, which service asked, and who decided. */
export type ManagementRequestEntry = ManagementRequest & {
  targetName: string;
  targetEmail: string;
  /** The service's name; null when it has none, or the client is gone. */
  clientName: string | null;
  /** False once the client is deleted. */
  clientExists: boolean;
  clientDisabled: boolean;
  decidedByName: string | null;
};

const decider = alias(users, "decider");

function entries(db: Executor) {
  return db
    .select({
      request: managementRequests,
      targetName: users.name,
      targetEmail: users.email,
      clientName: oauthClients.name,
      clientRowId: oauthClients.id,
      clientDisabled: oauthClients.disabled,
      decidedByName: decider.name,
    })
    .from(managementRequests)
    .innerJoin(users, eq(users.id, managementRequests.targetUserId))
    .leftJoin(oauthClients, eq(oauthClients.clientId, managementRequests.clientId))
    .leftJoin(decider, eq(decider.id, managementRequests.decidedByUserId));
}

type EntryRow = Awaited<ReturnType<typeof entries>>[number];

function entry(row: EntryRow): ManagementRequestEntry {
  return {
    ...row.request,
    targetName: row.targetName,
    targetEmail: row.targetEmail,
    clientName: row.clientName,
    clientExists: row.clientRowId !== null,
    clientDisabled: row.clientDisabled ?? false,
    decidedByName: row.decidedByName,
  };
}

/** A pending request past its time, as everyone should see it: expired. */
function withExpiry<T extends ManagementRequest>(request: T, now: Date): T {
  return request.status === "pending" && request.expiresAt <= now
    ? { ...request, status: "expired" }
    : request;
}

export async function getManagementRequest(
  db: Executor,
  id: string,
  now = new Date(),
): Promise<ManagementRequestEntry | undefined> {
  const [row] = await entries(db).where(eq(managementRequests.id, id)).limit(1);
  return row ? withExpiry(entry(row), now) : undefined;
}

/** Waiting (oldest first, so the longest wait is on top), or decided (newest first). */
export type ManagementRequestView = "pending" | "decided";

const DECIDED: ManagementRequestStatus[] = ["approved", "denied", "expired", "failed"];

function viewFilter(view: ManagementRequestView, now: Date, targetUserId?: string) {
  return and(
    view === "pending"
      ? and(eq(managementRequests.status, "pending"), gt(managementRequests.expiresAt, now))
      : inArray(managementRequests.status, DECIDED),
    targetUserId ? eq(managementRequests.targetUserId, targetUserId) : undefined,
  );
}

export async function listManagementRequests(
  db: Executor,
  {
    view,
    targetUserId,
    limit,
    offset = 0,
  }: { view: ManagementRequestView; targetUserId?: string; limit: number; offset?: number },
  now = new Date(),
): Promise<ManagementRequestEntry[]> {
  if (view === "decided") await expireManagementRequests(db, now);
  const rows = await entries(db)
    .where(viewFilter(view, now, targetUserId))
    .orderBy(
      view === "pending" ? managementRequests.createdAt : desc(managementRequests.decidedAt),
      desc(managementRequests.createdAt),
      managementRequests.id,
    )
    .limit(Math.min(limit, 100))
    .offset(offset);
  return rows.map((row) => withExpiry(entry(row), now));
}

export async function countManagementRequests(
  db: Executor,
  { view, targetUserId }: { view: ManagementRequestView; targetUserId?: string },
  now = new Date(),
): Promise<number> {
  if (view === "decided") await expireManagementRequests(db, now);
  const [row] = await db
    .select({ value: count() })
    .from(managementRequests)
    .where(viewFilter(view, now, targetUserId));
  return row?.value ?? 0;
}

/**
 * An admin's decision on a pending request, taken once: of two admins deciding at the same
 * time, or a decision racing the expiry, only one gets the request back.
 */
export async function decideManagementRequest(
  db: Executor,
  {
    id,
    decision,
    adminId,
    note,
  }: { id: string; decision: "approved" | "denied"; adminId: string; note?: string | undefined },
  now = new Date(),
): Promise<ManagementRequest | undefined> {
  const [decided] = await db
    .update(managementRequests)
    .set({ status: decision, decidedByUserId: adminId, decidedAt: now, note: note ?? null })
    .where(
      and(
        eq(managementRequests.id, id),
        eq(managementRequests.status, "pending"),
        gt(managementRequests.expiresAt, now),
      ),
    )
    .returning();
  return decided;
}

/** An approved request that couldn't be done, and why (a fixed word). */
export async function failManagementRequest(
  db: Executor,
  id: string,
  problem: string,
): Promise<void> {
  await db
    .update(managementRequests)
    .set({ status: "failed", problem })
    .where(and(eq(managementRequests.id, id), eq(managementRequests.status, "approved")));
}

/** What a service asks about its own requests: by status, about one account, settled since. */
export type ClientRequestFilter = {
  clientId: string;
  status?: ManagementRequestStatus | undefined;
  targetUserId?: string | undefined;
  /** Only requests decided or expired at or after this time. */
  settledSince?: Date | undefined;
};

function clientFilter(filter: ClientRequestFilter): SQL | undefined {
  return and(
    eq(managementRequests.clientId, filter.clientId),
    filter.status ? eq(managementRequests.status, filter.status) : undefined,
    filter.targetUserId ? eq(managementRequests.targetUserId, filter.targetUserId) : undefined,
    filter.settledSince
      ? and(
          ne(managementRequests.status, "pending"),
          gte(
            sql`coalesce(${managementRequests.decidedAt}, ${managementRequests.expiresAt})`,
            filter.settledSince,
          ),
        )
      : undefined,
  );
}

/**
 * One service's requests, newest first, for the service itself (the management API's list).
 * Marks what has expired first, so `status` is always current.
 */
export async function listClientManagementRequests(
  db: Executor,
  filter: ClientRequestFilter & { limit: number; offset?: number },
  now = new Date(),
): Promise<ManagementRequest[]> {
  await expireManagementRequests(db, now);
  return db
    .select()
    .from(managementRequests)
    .where(clientFilter(filter))
    .orderBy(desc(managementRequests.createdAt), managementRequests.id)
    .limit(Math.min(filter.limit, 100))
    .offset(filter.offset ?? 0);
}

export async function countClientManagementRequests(
  db: Executor,
  filter: ClientRequestFilter,
  now = new Date(),
): Promise<number> {
  await expireManagementRequests(db, now);
  const [row] = await db
    .select({ value: count() })
    .from(managementRequests)
    .where(clientFilter(filter));
  return row?.value ?? 0;
}
