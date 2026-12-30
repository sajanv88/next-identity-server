import {
  type Executor,
  emailInSsoDomains,
  queueWebhookDeliveries,
  verifiedOrganizationDomains,
  type WebhookTarget,
  webhookPerson,
  webhookTargets,
} from "@repo/db";
import type { CachedRead } from "@/shared/config/cached-read";
import {
  carriesPersonalData,
  eventPayload,
  isAccountEvent,
  type Person,
  type WebhookEventData,
  type WebhookEventType,
} from "./events";

// An event becomes one delivery row per webhook that wants it. A person's own sign-ins and
// changes don't wait for it (a slow insert never slows a sign-in); what an admin, the platform
// or the directory does awaits it, so the event is stored before the answer. A refused insert
// is tried again before the event is dropped and logged by its code. While webhooks are off,
// nothing is written, so nothing piles up.

export type EmitOptions = {
  /** The person as they were, for an event about an account that's gone. */
  person?: Person | undefined;
  /** When it happened, if not now: the end of a timed disable announced later. */
  occurredAt?: Date | undefined;
};

export type WebhookEvents = {
  /** Resolves once the event is stored, or dropped. It never rejects. */
  emit<T extends WebhookEventType>(
    type: T,
    /** A promise when part of it needs reading. */
    data: WebhookEventData[T] | Promise<WebhookEventData[T]>,
    options?: EmitOptions,
  ): Promise<void>;
  settled(): Promise<void>;
};

export type WebhookEventsDeps = {
  database: Executor;
  /** Whether an admin turned webhooks on. */
  enabled: CachedRead<boolean>;
  /** Called once rows are written, so the sender needn't wait for its next round. */
  onQueued?: () => void;
  now?: () => Date;
  /** Waits before trying a refused insert again. */
  retryDelaysMs?: readonly number[];
};

const RETRY_DELAYS_MS = [1_000, 5_000];

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The webhooks scoped to organizations that manage this account. Only an account known to be a
 * plain user can be: a server admin is nobody's, and a person without a role isn't sent.
 */
async function inScope(
  database: Executor,
  targets: WebhookTarget[],
  person: (Person & { role?: string | undefined }) | undefined,
): Promise<WebhookTarget[]> {
  const scoped = targets.filter((target) => target.organizationIds.length > 0);
  if (scoped.length === 0) return targets;
  const domains = person
    ? await verifiedOrganizationDomains(database, [
        ...new Set(scoped.flatMap((target) => target.organizationIds)),
      ])
    : [];
  return targets.filter((target) => {
    if (target.organizationIds.length === 0) return true;
    if (person?.role !== "user") return false;
    const own = domains
      .filter((row) => target.organizationIds.includes(row.organizationId))
      .map((row) => row.domain);
    return emailInSsoDomains(person.email, own);
  });
}

export function createWebhookEvents({
  database,
  enabled,
  onQueued,
  now = () => new Date(),
  retryDelaysMs = RETRY_DELAYS_MS,
}: WebhookEventsDeps): WebhookEvents {
  const pending = new Set<Promise<void>>();

  async function store<T extends WebhookEventType>(
    type: T,
    eventData: WebhookEventData[T] | Promise<WebhookEventData[T]>,
    { person: given, occurredAt }: EmitOptions,
  ): Promise<void> {
    const data = await eventData;
    if (!(await enabled.get())) return;
    let targets = await webhookTargets(database, type);
    if (targets.length === 0) return;
    const userId = "user_id" in data ? data.user_id : undefined;
    const scoped = isAccountEvent(type) && targets.some((t) => t.organizationIds.length > 0);
    const wantsPerson =
      scoped || (carriesPersonalData(type) && targets.some((t) => t.includePersonalData));
    const person =
      wantsPerson && userId ? (given ?? (await webhookPerson(database, userId))) : undefined;
    if (scoped) targets = await inScope(database, targets, person);
    if (targets.length === 0) return;
    const at = occurredAt ?? now();
    const rows = targets.map((target) => ({
      webhookId: target.id,
      jti: crypto.randomUUID(),
      eventType: type,
      payload: eventPayload(
        type,
        data,
        at,
        target.includePersonalData && carriesPersonalData(type) ? person : undefined,
      ),
    }));
    for (let attempt = 0; ; attempt += 1) {
      try {
        await queueWebhookDeliveries(database, rows);
        break;
      } catch (error) {
        const delay = retryDelaysMs[attempt];
        if (delay === undefined) throw error;
        await sleep(delay);
      }
    }
    onQueued?.();
  }

  return {
    emit(type, eventData, options = {}) {
      const task = store(type, eventData, options)
        .catch((error: unknown) => {
          const code =
            error && typeof error === "object" && "code" in error ? String(error.code) : "unknown";
          console.error(JSON.stringify({ level: "error", msg: "webhook event dropped", code }));
        })
        .finally(() => pending.delete(task));
      pending.add(task);
      return task;
    },
    async settled() {
      while (pending.size > 0) await Promise.all([...pending]);
    },
  };
}
