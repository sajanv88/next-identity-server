import type { NewAdminAction } from "@repo/db";
import type { WebhookEvents } from "./emitter";
import type { Person } from "./events";

// What someone else did to an account becomes the event receivers know it by, from what the
// audit log (admin_actions) records: an admin, a service through the APIs, the directory.

export type AccountAction = Pick<
  NewAdminAction,
  "action" | "targetUserId" | "detail" | "organizationId"
> & {
  actor?: NewAdminAction["actor"] | undefined;
  byDirectory?: boolean | undefined;
};

const isDate = (value: string | undefined) =>
  value !== undefined && !Number.isNaN(Date.parse(value));

/** Resolves once the event is stored (or dropped), so the caller can answer after it. */
export function emitAccountAction(
  webhooks: WebhookEvents,
  entry: AccountAction,
  /** The person as they were, for a deletion. */
  person?: Person,
): Promise<void> {
  const user_id = entry.targetUserId;
  const actor = {
    actor_user_id: entry.actor?.userId,
    actor_client_id: entry.actor?.clientId,
    organization_id: entry.organizationId,
  };
  switch (entry.action) {
    case "user.disable":
      return webhooks.emit("user.disabled", {
        user_id,
        until: isDate(entry.detail) ? entry.detail : undefined,
        by_directory: entry.byDirectory,
        ...actor,
      });
    case "user.enable":
      return webhooks.emit("user.enabled", { user_id, by_directory: entry.byDirectory, ...actor });
    case "user.delete":
      return webhooks.emit("user.deleted", { user_id, ...actor }, { person });
    case "user.sign_out":
      return webhooks.emit("user.signed_out_everywhere", {
        user_id,
        initiating_entity: "admin",
        ...actor,
      });
    case "user.two_factor.reset":
      return webhooks.emit("user.credential_changed", {
        user_id,
        credential_type: "app",
        change_type: "delete",
        initiating_entity: "admin",
        ...actor,
      });
    case "user.role":
      return webhooks.emit("user.updated", {
        user_id,
        changed: ["role"],
        role: entry.detail ?? undefined,
        ...actor,
      });
    case "user.grant_remove":
      if (entry.detail) {
        return webhooks.emit("access.removed", { user_id, client_id: entry.detail, ...actor });
      }
      return Promise.resolve();
    default:
      return Promise.resolve();
  }
}
