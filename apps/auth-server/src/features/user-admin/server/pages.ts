import "server-only";
import {
  type AdminActionEntry,
  countActiveSessions,
  countManagementRequests,
  countPasskeys,
  countPendingManagementRequests,
  countUsers,
  db,
  getOAuthClient,
  getUserDetail,
  listActiveSessions,
  listAdminActions,
  listManagementRequests,
  listUserGrants,
  listUsers,
  type ManagementRequestEntry,
  type UserStatus,
  type UserSummary,
  userStatus,
} from "@repo/db";
import { notFound } from "next/navigation";
import { getTwoFactorPolicy } from "@/shared/auth/auth";
import { toSessionRow } from "@/shared/auth/devices";
import { requireAdmin } from "@/shared/auth/session";
import { type TwoFactorPolicy, twoFactorRequired } from "@/shared/auth/two-factor-policy";
import { env } from "@/shared/config/env";
import { pageOffset, pageWindow } from "@/shared/validation/paging";
import { toGrantRow } from "../grants";
import { REQUESTS_PATH, USERS_PATH, userPath } from "../paths";
import { REQUESTS_PER_PAGE } from "../schemas/requests";
import { USER_SESSIONS_PER_PAGE, USERS_PER_PAGE } from "../schemas/users";
import type {
  GrantRow,
  HistoryEntry,
  RequestProblem,
  RequestRow,
  RequestsPage,
  RequestView,
  TwoFactorState,
  UserProfile,
  UserRow,
  UserSessionsPage,
  UsersPage,
} from "../types";

function twoFactorState(user: UserSummary, policy: TwoFactorPolicy): TwoFactorState {
  if (user.twoFactorEnabled) return "on";
  return twoFactorRequired(user, policy) ? "pending" : "off";
}

export function toUserRow(
  user: UserSummary,
  policy: TwoFactorPolicy,
  now: Date = new Date(),
): UserRow {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    image: user.image,
    role: user.role,
    status: userStatus(user, now),
    twoFactor: twoFactorState(user, policy),
    lastActiveAt: user.lastActiveAt?.toISOString() ?? null,
    createdAt: user.createdAt.toISOString(),
  };
}

/** Who did it: an admin, a service, an admin approving a service's request, or a directory. */
function historyActor(entry: AdminActionEntry): string {
  if (entry.byDirectory) return "The company's directory";
  if (!entry.actorClientId) return entry.actorName ?? "A former admin";
  if (!entry.actorUserId) return "A service";
  return `${entry.actorName ?? "A former admin"}, approving a service's request`;
}

export function toHistoryEntry(entry: AdminActionEntry): HistoryEntry {
  return {
    id: entry.id,
    action: entry.action,
    detail: entry.detail,
    by: historyActor(entry),
    at: entry.createdAt.toISOString(),
  };
}

/**
 * One page of the list, newest first. A page past the end is the last one, so the caller can
 * send the browser there. Checks the admin session itself.
 */
export async function listUsersForAdmin(query: {
  page: number;
  search: string;
  status: UserStatus | undefined;
}): Promise<UsersPage> {
  await requireAdmin(USERS_PATH);
  const filter = { search: query.search, status: query.status };
  const window = pageWindow(query.page, await countUsers(db, filter), USERS_PER_PAGE);
  const rows = await listUsers(db, {
    ...filter,
    limit: USERS_PER_PAGE,
    offset: pageOffset(window),
  });
  const policy = await getTwoFactorPolicy();
  return { ...window, users: rows.map((row) => toUserRow(row, policy)), ...filter };
}

/** A user's admin page, or the not-found page. Checks the admin session itself. */
export async function userProfileForAdmin(id: string): Promise<UserProfile> {
  const session = await requireAdmin(userPath(id));
  const user = await getUserDetail(db, id);
  if (!user) notFound();
  const now = new Date();
  const [activeSessions, passkeys] = await Promise.all([
    countActiveSessions(db, id, now),
    countPasskeys(db, id),
  ]);
  const disabled = userStatus(user, now) === "disabled";
  const policy = await getTwoFactorPolicy();
  return {
    ...toUserRow(user, policy, now),
    disabledUntil: disabled ? (user.banExpires?.toISOString() ?? null) : null,
    disabledReason: disabled ? user.banReason : null,
    twoFactorRequired: user.twoFactorRequired,
    twoFactorRequiredAsAdmin: user.role === "admin" && policy.requiredForAdmins,
    activeSessions,
    passkeys,
    isSelf: session.user.id === id,
  };
}

/**
 * One page of where a user is signed in, most recently used first. A page past the end is the
 * last one, so the caller can send the browser there. Checks the admin session itself.
 */
export async function userSessionsForAdmin(id: string, page: number): Promise<UserSessionsPage> {
  await requireAdmin(userPath(id));
  const now = new Date();
  const window = pageWindow(page, await countActiveSessions(db, id, now), USER_SESSIONS_PER_PAGE);
  const rows = await listActiveSessions(db, id, {
    limit: USER_SESSIONS_PER_PAGE,
    offset: pageOffset(window),
    now,
  });
  // No row is "this device": the admin is looking at someone else's sessions.
  return { ...window, sessions: rows.map((row) => toSessionRow(row)) };
}

const isGrantRemoval = (entry: HistoryEntry) => entry.action === "user.grant_remove";

/** What admins did to a user's account, newest first. Checks the admin session itself. */
export async function userHistoryForAdmin(id: string): Promise<HistoryEntry[]> {
  await requireAdmin(userPath(id));
  const entries = (await listAdminActions(db, id)).map(toHistoryEntry);
  // An app's access removed: its name, as it is now, or its id once it's gone.
  const removed = [...new Set(entries.filter(isGrantRemoval).map((entry) => entry.detail ?? ""))];
  const names = new Map(
    await Promise.all(
      removed.map(async (clientId) => {
        const client = await getOAuthClient(db, clientId);
        return [clientId, client?.name ?? clientId] as const;
      }),
    ),
  );
  return entries.map((entry) =>
    isGrantRemoval(entry) ? { ...entry, app: names.get(entry.detail ?? "") ?? "an app" } : entry,
  );
}

/** The apps that hold access to a user's account. Checks the admin session itself. */
export async function userGrantsForAdmin(id: string): Promise<GrantRow[]> {
  await requireAdmin(userPath(id));
  return (await listUserGrants(db, id)).map(toGrantRow);
}

/** Whether the management API is on: without it, there are no requests to decide. */
export function managementApiEnabled(): boolean {
  return env().oauth.managementResource !== undefined;
}

export function toRequestRow(request: ManagementRequestEntry): RequestRow {
  return {
    id: request.id,
    action: request.action,
    status: request.status,
    userId: request.targetUserId,
    userName: request.targetName,
    userEmail: request.targetEmail,
    service: request.clientExists
      ? (request.clientName ?? "A service without a name")
      : "A deleted service",
    serviceGone: !request.clientExists || request.clientDisabled,
    until: request.disableUntil?.toISOString() ?? null,
    reason: request.reason,
    note: request.note,
    problem: (request.problem as RequestProblem | null) ?? null,
    decidedBy: request.decidedAt ? (request.decidedByName ?? "A former admin") : null,
    decidedAt: request.decidedAt?.toISOString() ?? null,
    createdAt: request.createdAt.toISOString(),
    expiresAt: request.expiresAt.toISOString(),
  };
}

/**
 * One page of the requests screen: waiting (oldest first) or decided (newest first). A page
 * past the end is the last one, so the caller can send the browser there. Checks the admin
 * session itself; the not-found page when the management API is off.
 */
export async function requestsForAdmin(query: {
  view: RequestView;
  page: number;
}): Promise<RequestsPage> {
  await requireAdmin(REQUESTS_PATH);
  if (!managementApiEnabled()) notFound();
  const now = new Date();
  const total = await countManagementRequests(db, { view: query.view }, now);
  const window = pageWindow(query.page, total, REQUESTS_PER_PAGE);
  const rows = await listManagementRequests(
    db,
    { view: query.view, limit: REQUESTS_PER_PAGE, offset: pageOffset(window) },
    now,
  );
  return {
    ...window,
    view: query.view,
    requests: rows.map(toRequestRow),
    pendingCount:
      query.view === "pending" ? total : await countPendingManagementRequests(db, {}, now),
  };
}

/** How many service requests about this account wait for an admin (0 with the API off). */
export async function pendingRequestsForUser(id: string): Promise<number> {
  await requireAdmin(userPath(id));
  if (!managementApiEnabled()) return 0;
  return countPendingManagementRequests(db, { targetUserId: id });
}
