import "server-only";
import {
  addTrustedOrigin,
  countTrustedOrigins,
  db,
  type Executor,
  listTrustedOrigins,
  removeTrustedOrigin,
  type TrustedOriginSummary,
} from "@repo/db";
import { requireAdmin } from "@/shared/auth/session";
import { type AddedOrigins, MAX_ADDED_ORIGINS } from "@/shared/auth/trusted-origins";
import { env, type ServerEnv } from "@/shared/config/env";
import type { WebhookEvents } from "@/shared/webhooks/emitter";
import type { AddOriginInput } from "../schemas/origin";
import type { AddOriginProblem, TrustedOriginRow, TrustedOriginsList } from "../types";

// The origins Better Auth trusts besides the deployment's TRUSTED_ORIGINS. The setting's own are
// listed, never stored or removed here: changing them is a deployment's change.

export const TRUSTED_ORIGINS_PATH = "/admin/origins";

export type OriginDeps = {
  db: Executor;
  env: Pick<ServerEnv, "isProduction" | "betterAuthUrl" | "trustedOrigins">;
  /** The cache Better Auth reads, cleared after a change so it applies here at once. */
  addedOrigins: AddedOrigins;
  webhooks: WebhookEvents;
};

export function toAddedRow(origin: TrustedOriginSummary): TrustedOriginRow {
  return {
    source: "added",
    id: origin.id,
    origin: origin.origin,
    label: origin.label,
    addedBy: origin.createdBy?.name ?? null,
    addedAt: origin.createdAt.toISOString(),
  };
}

/** The deployment's origins, then those admins added, oldest first. */
export async function trustedOriginsList(
  database: Executor,
  deployment: readonly string[],
): Promise<TrustedOriginsList> {
  const added = await listTrustedOrigins(database);
  return {
    rows: [
      ...deployment.map((origin): TrustedOriginRow => ({ source: "deployment", origin })),
      ...added.map(toAddedRow),
    ],
    added: added.length,
  };
}

/** The list for the screen. Checks the admin session itself. */
export async function listTrustedOriginsForAdmin(): Promise<TrustedOriginsList> {
  await requireAdmin(TRUSTED_ORIGINS_PATH);
  return trustedOriginsList(db, env().trustedOrigins);
}

/** Adds an origin `input` checked as one, unless it's trusted already or can't be. */
export async function addOrigin(
  deps: OriginDeps,
  actorUserId: string,
  input: AddOriginInput,
): Promise<{ kind: "added"; origin: string } | { kind: "problem"; problem: AddOriginProblem }> {
  const problem = (problem: AddOriginProblem) => ({ kind: "problem" as const, problem });
  const { origin } = input;
  if (origin === new URL(deps.env.betterAuthUrl).origin) return problem("own-origin");
  if (deps.env.trustedOrigins.includes(origin)) return problem("deployment");
  // As TRUSTED_ORIGINS: in production, a page on http could be changed on its way.
  if (deps.env.isProduction && !origin.startsWith("https://")) return problem("insecure");
  if ((await countTrustedOrigins(deps.db)) >= MAX_ADDED_ORIGINS) return problem("limit");

  const added = await addTrustedOrigin(deps.db, {
    origin,
    label: input.label,
    createdBy: actorUserId,
  });
  if (added.status === "duplicate") return problem("duplicate");
  deps.addedOrigins.clear();
  await deps.webhooks.emit("trusted_origin.added", { origin, actor_user_id: actorUserId });
  return { kind: "added", origin };
}

/** Removes an origin an admin added. `missing` when it's gone already. */
export async function removeOrigin(
  deps: Pick<OriginDeps, "db" | "addedOrigins" | "webhooks">,
  actorUserId: string,
  id: string,
): Promise<{ kind: "removed"; origin: string } | { kind: "missing" }> {
  const origin = await removeTrustedOrigin(deps.db, id);
  if (origin === null) return { kind: "missing" };
  deps.addedOrigins.clear();
  await deps.webhooks.emit("trusted_origin.removed", { origin, actor_user_id: actorUserId });
  return { kind: "removed", origin };
}
