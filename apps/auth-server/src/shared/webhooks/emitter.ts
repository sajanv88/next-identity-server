import { type Executor, queueWebhookDeliveries, webhookPerson, webhookTargets } from "@repo/db";
import type { CachedRead } from "@/shared/config/cached-read";
import {
  carriesPersonalData,
  eventPayload,
  type Person,
  type WebhookEventData,
  type WebhookEventType,
} from "./events";

// An event becomes one delivery row per webhook that wants it, written after the response as
// the activity log is: a slow insert never slows a sign-in, and a failed one is logged by its
// code and dropped. While webhooks are off, nothing is written, so nothing piles up.

export type WebhookEvents = {
  emit<T extends WebhookEventType>(
    type: T,
    /** A promise when part of it needs reading; it's awaited after the response. */
    data: WebhookEventData[T] | Promise<WebhookEventData[T]>,
    /** The person as they were, for an event about an account that's gone. */
    options?: { person?: Person | undefined },
  ): void;
  settled(): Promise<void>;
};

export type WebhookEventsDeps = {
  database: Executor;
  /** Whether an admin turned webhooks on. */
  enabled: CachedRead<boolean>;
  /** Called once rows are written, so the sender needn't wait for its next round. */
  onQueued?: () => void;
  now?: () => Date;
};

export function createWebhookEvents({
  database,
  enabled,
  onQueued,
  now = () => new Date(),
}: WebhookEventsDeps): WebhookEvents {
  const pending = new Set<Promise<void>>();
  return {
    emit(type, eventData, options = {}) {
      const occurredAt = now();
      const task = (async () => {
        const data = await eventData;
        if (!(await enabled.get())) return;
        const targets = await webhookTargets(database, type);
        if (targets.length === 0) return;
        const userId = "user_id" in data ? data.user_id : undefined;
        const wantsPerson =
          carriesPersonalData(type) && targets.some((target) => target.includePersonalData);
        const person =
          wantsPerson && userId
            ? (options.person ?? (await webhookPerson(database, userId)))
            : undefined;
        await queueWebhookDeliveries(
          database,
          targets.map((target) => ({
            webhookId: target.id,
            jti: crypto.randomUUID(),
            eventType: type,
            payload: eventPayload(
              type,
              data,
              occurredAt,
              target.includePersonalData ? person : undefined,
            ),
          })),
        );
        onQueued?.();
      })()
        .catch((error: unknown) => {
          const code =
            error && typeof error === "object" && "code" in error ? String(error.code) : "unknown";
          console.error(JSON.stringify({ level: "error", msg: "webhook event dropped", code }));
        })
        .finally(() => pending.delete(task));
      pending.add(task);
    },
    async settled() {
      while (pending.size > 0) await Promise.all([...pending]);
    },
  };
}
