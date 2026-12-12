import "server-only";
import {
  decideManagementRequest,
  failManagementRequest,
  getManagementRequest,
  getUserDetail,
  latestAdminAction,
  type ManagementRequestEntry,
  recordAdminAction,
  userStatus,
} from "@repo/db";
import { AUTH_PAGES } from "@/shared/auth/auth-pages";
import { accountDisabledTemplate, accountEnabledTemplate } from "@/shared/email";
import type { DecideRequestInput } from "../schemas/requests";
import type { RequestProblem, RequestResult } from "../types";
import { type AdminDeps, brand, languageOf, OK, run, untilText } from "./manage";

// An admin's decision on what a service asked the management API to do. Nothing a service
// asks for happens until an admin approves it here; then it's done as the Users screen does
// it, through Better Auth's admin endpoints with the admin's own session (which check the
// admin role again), and the history records both the admin and the service.

const fail = (problem: RequestProblem) => ({ ok: false, problem }) as const;

/** What would stop the request from being done now; undefined when nothing does. */
async function blocker(
  deps: AdminDeps,
  request: ManagementRequestEntry,
  now: Date,
): Promise<RequestProblem | undefined> {
  if (request.targetUserId === deps.actor.userId) return "self";
  const user = await getUserDetail(deps.db, request.targetUserId);
  if (!user) return "not-found";
  if (user.role === "admin") return "admin-account";
  if (!request.clientExists || request.clientDisabled) return "service-gone";
  if (request.action === "user.disable" && request.disableUntil) {
    if (request.disableUntil.getTime() - now.getTime() < 60_000) return "until-passed";
  }
  if (request.action === "user.enable") {
    if (userStatus(user, now) !== "disabled") return "not-disabled";
    const disabled = await latestAdminAction(deps.db, user.id, "user.disable");
    if (!disabled?.actorClientId) return "disabled-by-admin";
  }
  return undefined;
}

/** The language of the person a request is about, for the email that tells them. */
async function targetLanguage(deps: AdminDeps, userId: string) {
  return languageOf(deps, (await getUserDetail(deps.db, userId))?.locale);
}

/** Does what the approved request asks, and records it. */
async function carryOut(
  deps: AdminDeps,
  request: ManagementRequestEntry,
  now: Date,
): Promise<RequestResult> {
  const userId = request.targetUserId;
  const actor = { userId: deps.actor.userId, clientId: request.clientId };

  if (request.action === "user.sign_out") {
    const result = await run(deps, "/admin/revoke-user-sessions", { userId });
    if (!result.ok) return fail(result.problem);
    await recordAdminAction(deps.db, { action: "user.sign_out", targetUserId: userId, actor });
    return OK;
  }

  if (request.action === "user.disable") {
    const until = request.disableUntil ?? undefined;
    const result = await run(deps, "/admin/ban-user", {
      userId,
      ...(request.reason ? { banReason: request.reason } : {}),
      ...(until ? { banExpiresIn: Math.floor((until.getTime() - now.getTime()) / 1000) } : {}),
    });
    if (!result.ok) return fail(result.problem);
    await recordAdminAction(deps.db, {
      action: "user.disable",
      targetUserId: userId,
      actor,
      detail: until?.toISOString(),
    });
    deps.sendEmail(
      request.targetEmail,
      targetLanguage(deps, userId).then((locale) =>
        accountDisabledTemplate({
          ...brand(deps.env),
          locale,
          until: until ? untilText(until, locale) : undefined,
        }),
      ),
    );
    return OK;
  }

  const result = await run(deps, "/admin/unban-user", { userId });
  if (!result.ok) return fail(result.problem);
  await recordAdminAction(deps.db, { action: "user.enable", targetUserId: userId, actor });
  deps.sendEmail(
    request.targetEmail,
    targetLanguage(deps, userId).then((locale) =>
      accountEnabledTemplate({
        ...brand(deps.env),
        locale,
        loginUrl: `${deps.env.betterAuthUrl}${AUTH_PAGES.login}`,
      }),
    ),
  );
  return OK;
}

/**
 * Approves (and carries out) or denies a waiting request. A request something stops is left
 * waiting, with the reason, so the admin can deny it; one that fails while being carried out is
 * marked failed. Of two admins deciding at once, only one decision counts.
 */
export async function decideRequest(
  deps: AdminDeps,
  input: DecideRequestInput,
  now: Date = new Date(),
): Promise<RequestResult> {
  const request = await getManagementRequest(deps.db, input.requestId, now);
  if (!request) return fail("not-found");
  if (request.status !== "pending") return fail("decided");

  const decision = {
    id: request.id,
    adminId: deps.actor.userId,
    note: input.note || undefined,
  };
  if (input.decision === "deny") {
    const denied = await decideManagementRequest(deps.db, { ...decision, decision: "denied" }, now);
    return denied ? OK : fail("decided");
  }

  const blocked = await blocker(deps, request, now);
  if (blocked) return fail(blocked);
  const approved = await decideManagementRequest(
    deps.db,
    { ...decision, decision: "approved" },
    now,
  );
  if (!approved) return fail("decided");
  const result = await carryOut(deps, request, now);
  if (!result.ok) await failManagementRequest(deps.db, request.id, result.problem);
  return result;
}
