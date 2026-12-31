import { and, arrayContains, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import type { Executor } from "../executor";
import { oauthClients } from "../schema/oauth-clients";
import { organizationDomains } from "../schema/organizations";
import { users } from "../schema/users";
import {
  webhookDeliveries,
  webhookDisableLapses,
  webhookSettings,
  webhooks,
} from "../schema/webhooks";

// Webhooks: where events go, and each delivery's progress. The app decides what an event says
// and signs it; these only store and hand out the rows.

export async function getWebhookSettings(db: Executor): Promise<{ enabled: boolean }> {
  const [row] = await db
    .select({ enabled: webhookSettings.enabled })
    .from(webhookSettings)
    .limit(1);
  return { enabled: row?.enabled ?? false };
}

export async function saveWebhookSettings(
  db: Executor,
  settings: { enabled: boolean; updatedBy: string | null },
): Promise<void> {
  await db
    .insert(webhookSettings)
    .values({ id: 1, ...settings })
    .onConflictDoUpdate({
      target: webhookSettings.id,
      set: { ...settings, updatedAt: new Date() },
    });
}

export type NewWebhook = {
  clientId: string;
  url: string;
  events: readonly string[];
  includePersonalData: boolean;
  /** Empty or left out for every account. */
  organizationIds?: readonly string[];
  createdBy: string | null;
};

export async function createWebhook(db: Executor, webhook: NewWebhook): Promise<string> {
  const [row] = await db
    .insert(webhooks)
    .values({
      ...webhook,
      events: [...webhook.events],
      organizationIds: [...(webhook.organizationIds ?? [])],
    })
    .returning({ id: webhooks.id });
  if (!row) throw new Error("webhook not created");
  return row.id;
}

export type WebhookTarget = {
  id: string;
  includePersonalData: boolean;
  /** Empty for every account. */
  organizationIds: string[];
};

/** The webhooks an event of this type goes to: on, wanting it, and for a service that's on. */
export async function webhookTargets(db: Executor, eventType: string): Promise<WebhookTarget[]> {
  return db
    .select({
      id: webhooks.id,
      includePersonalData: webhooks.includePersonalData,
      organizationIds: webhooks.organizationIds,
    })
    .from(webhooks)
    .innerJoin(oauthClients, eq(oauthClients.clientId, webhooks.clientId))
    .where(
      and(
        eq(webhooks.enabled, true),
        eq(oauthClients.disabled, false),
        arrayContains(webhooks.events, [eventType]),
      ),
    );
}

export type NewWebhookDelivery = {
  webhookId: string;
  jti: string;
  eventType: string;
  payload: Record<string, unknown>;
};

export async function queueWebhookDeliveries(
  db: Executor,
  deliveries: readonly NewWebhookDelivery[],
  now = new Date(),
): Promise<void> {
  if (deliveries.length === 0) return;
  await db
    .insert(webhookDeliveries)
    .values(deliveries.map((delivery) => ({ ...delivery, nextAttemptAt: now })));
}

/** What the app needs about an account to put it in a user.* event with personal data. */
export async function webhookPerson(
  db: Executor,
  userId: string,
): Promise<{ email: string; emailVerified: boolean; name: string; role: string } | undefined> {
  const [row] = await db
    .select({
      email: users.email,
      emailVerified: users.emailVerified,
      name: users.name,
      role: users.role,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return row;
}

export type ClaimedDelivery = {
  id: string;
  jti: string;
  eventType: string;
  payload: Record<string, unknown>;
  /** Counting this one. */
  attempts: number;
  webhookId: string;
  url: string;
  clientId: string;
};

export type ClaimOptions = {
  now: Date;
  /** How long this replica has to send them before another may. */
  claimMs: number;
  limit: number;
  /** At most this many being sent to one webhook at a time, by every replica together. */
  perWebhook: number;
};

/**
 * The deliveries due now, claimed for this replica: rows another replica holds are skipped, and
 * a claim that runs out (a replica stopped mid-send) makes the row due again. Only for webhooks
 * that are on, of services that are on.
 */
export async function claimWebhookDeliveries(
  db: Executor,
  { now, claimMs, limit, perWebhook }: ClaimOptions,
): Promise<ClaimedDelivery[]> {
  const at = sql`${now.toISOString()}::timestamptz`;
  const until = sql`${new Date(now.getTime() + claimMs).toISOString()}::timestamptz`;
  const result = await db.execute(sql`
    with sending as (
      select webhook_id, count(*)::int as n from webhook_deliveries
      where status = 'pending' and claimed_until > ${at}
      group by webhook_id
    ),
    ranked as (
      select d.id,
        row_number() over (partition by d.webhook_id order by d.next_attempt_at, d.created_at) as position,
        coalesce(s.n, 0) as sending
      from webhook_deliveries d
      join webhooks w on w.id = d.webhook_id
      join oauth_clients c on c.client_id = w.client_id
      left join sending s on s.webhook_id = d.webhook_id
      where d.status = 'pending' and d.next_attempt_at <= ${at}
        and (d.claimed_until is null or d.claimed_until <= ${at})
        and w.enabled and not c.disabled
    ),
    picked as (
      select d.id from webhook_deliveries d
      join ranked r on r.id = d.id
      where r.position + r.sending <= ${perWebhook}
      order by d.next_attempt_at
      limit ${limit}
      for update of d skip locked
    )
    update webhook_deliveries d
    set attempts = d.attempts + 1, claimed_until = ${until}
    from picked, webhooks w
    where d.id = picked.id and w.id = d.webhook_id
    returning d.id, d.jti, d.event_type as "eventType", d.payload, d.attempts,
      d.webhook_id as "webhookId", w.url, w.client_id as "clientId"
  `);
  return (result as unknown as { rows: ClaimedDelivery[] }).rows;
}

export async function markWebhookDelivered(
  db: Executor,
  delivery: { id: string; webhookId: string },
  status: number,
  now = new Date(),
): Promise<void> {
  await db
    .update(webhookDeliveries)
    .set({
      status: "delivered",
      lastStatus: status,
      lastProblem: null,
      deliveredAt: now,
      nextAttemptAt: null,
      claimedUntil: null,
    })
    .where(eq(webhookDeliveries.id, delivery.id));
  await db
    .update(webhooks)
    .set({ lastDeliveredAt: now })
    .where(eq(webhooks.id, delivery.webhookId));
}

export type DeliveryAnswer = { status: number | null; problem: string };

export async function retryWebhookDelivery(
  db: Executor,
  id: string,
  answer: DeliveryAnswer,
  nextAttemptAt: Date,
): Promise<void> {
  await db
    .update(webhookDeliveries)
    .set({
      lastStatus: answer.status,
      lastProblem: answer.problem,
      nextAttemptAt,
      claimedUntil: null,
    })
    .where(eq(webhookDeliveries.id, id));
}

export async function endWebhookDelivery(
  db: Executor,
  id: string,
  status: "failed" | "refused",
  answer: DeliveryAnswer,
): Promise<void> {
  await db
    .update(webhookDeliveries)
    .set({
      status,
      lastStatus: answer.status,
      lastProblem: answer.problem,
      nextAttemptAt: null,
      claimedUntil: null,
    })
    .where(eq(webhookDeliveries.id, id));
}

/**
 * Takes the right to tell the admins this webhook is failing, at most once per `quietMs`: the
 * webhook (and its service's name) when it's this caller's to send, else undefined.
 */
export async function claimWebhookFailureNotice(
  db: Executor,
  webhookId: string,
  { now, quietMs }: { now: Date; quietMs: number },
): Promise<{ url: string; clientId: string; clientName: string | null } | undefined> {
  const [row] = await db
    .update(webhooks)
    .set({ failureNotifiedAt: now })
    .where(
      and(
        eq(webhooks.id, webhookId),
        or(
          isNull(webhooks.failureNotifiedAt),
          lt(webhooks.failureNotifiedAt, new Date(now.getTime() - quietMs)),
        ),
      ),
    )
    .returning({ url: webhooks.url, clientId: webhooks.clientId });
  if (!row) return undefined;
  const [client] = await db
    .select({ name: oauthClients.name })
    .from(oauthClients)
    .where(eq(oauthClients.clientId, row.clientId))
    .limit(1);
  return { ...row, clientName: client?.name ?? null };
}

/** Deletes up to `batch` deliveries made before `cutoff`; how many went. */
export async function deleteWebhookDeliveriesBefore(
  db: Executor,
  cutoff: Date,
  batch = 5000,
): Promise<number> {
  const oldest = db
    .select({ id: webhookDeliveries.id })
    .from(webhookDeliveries)
    .where(lt(webhookDeliveries.createdAt, cutoff))
    .limit(batch);
  const deleted = await db
    .delete(webhookDeliveries)
    .where(inArray(webhookDeliveries.id, oldest))
    .returning({ id: webhookDeliveries.id });
  return deleted.length;
}

// The admin screen's reads and changes.

export type WebhookSummary = {
  id: string;
  clientId: string;
  /** The service's name, null if it has none. */
  clientName: string | null;
  clientDisabled: boolean;
  url: string;
  events: string[];
  includePersonalData: boolean;
  organizationIds: string[];
  enabled: boolean;
  createdAt: Date;
  lastDeliveredAt: Date | null;
  /** The latest delivery that ended failed or was refused, or one is waiting to retry. */
  failing: boolean;
};

const failing = sql<boolean>`(
  exists (
    select 1 from ${webhookDeliveries} d
    where d.webhook_id = ${webhooks.id} and d.status = 'pending' and d.attempts > 0
  )
  or coalesce((
    select d.status in ('failed', 'refused') from ${webhookDeliveries} d
    where d.webhook_id = ${webhooks.id} and d.status <> 'pending'
    order by d.created_at desc, d.id desc
    limit 1
  ), false)
)`;

const summary = {
  id: webhooks.id,
  clientId: webhooks.clientId,
  clientName: oauthClients.name,
  clientDisabled: oauthClients.disabled,
  url: webhooks.url,
  events: webhooks.events,
  includePersonalData: webhooks.includePersonalData,
  organizationIds: webhooks.organizationIds,
  enabled: webhooks.enabled,
  createdAt: webhooks.createdAt,
  lastDeliveredAt: webhooks.lastDeliveredAt,
  failing: failing.as("failing"),
};

/** Every webhook, newest first. */
export async function listWebhooks(db: Executor): Promise<WebhookSummary[]> {
  const rows = await db
    .select(summary)
    .from(webhooks)
    .innerJoin(oauthClients, eq(oauthClients.clientId, webhooks.clientId))
    .orderBy(sql`${webhooks.createdAt} desc`, webhooks.id);
  return rows.map((row) => ({ ...row, clientDisabled: row.clientDisabled ?? false }));
}

export async function countWebhooks(db: Executor): Promise<number> {
  const [row] = await db.select({ count: sql<number>`count(*)::int` }).from(webhooks);
  return row?.count ?? 0;
}

export async function getWebhook(db: Executor, id: string): Promise<WebhookSummary | undefined> {
  const [row] = await db
    .select(summary)
    .from(webhooks)
    .innerJoin(oauthClients, eq(oauthClients.clientId, webhooks.clientId))
    .where(eq(webhooks.id, id))
    .limit(1);
  return row ? { ...row, clientDisabled: row.clientDisabled ?? false } : undefined;
}

/** Whether a service already has a webhook at this URL. */
export async function webhookExists(db: Executor, clientId: string, url: string): Promise<boolean> {
  const [row] = await db
    .select({ id: webhooks.id })
    .from(webhooks)
    .where(and(eq(webhooks.clientId, clientId), eq(webhooks.url, url)))
    .limit(1);
  return row !== undefined;
}

/**
 * True if the webhook was there to change. Turning personal data off also takes it out of the
 * deliveries still waiting, so none goes out after the admin said no.
 */
export async function updateWebhook(
  db: Executor,
  id: string,
  change: {
    events?: readonly string[];
    includePersonalData?: boolean;
    organizationIds?: readonly string[];
    enabled?: boolean;
  },
): Promise<boolean> {
  const { events, organizationIds, ...rest } = change;
  return db.transaction(async (tx) => {
    const rows = await tx
      .update(webhooks)
      .set({
        ...rest,
        ...(events ? { events: [...events] } : {}),
        ...(organizationIds ? { organizationIds: [...organizationIds] } : {}),
      })
      .where(eq(webhooks.id, id))
      .returning({ id: webhooks.id });
    if (rows.length === 0) return false;
    if (change.includePersonalData === false) {
      await tx
        .update(webhookDeliveries)
        .set({ payload: sql`${webhookDeliveries.payload} - 'email' - 'email_verified' - 'name'` })
        .where(and(eq(webhookDeliveries.webhookId, id), eq(webhookDeliveries.status, "pending")));
    }
    return true;
  });
}

/** The verified domains of these organizations, for deciding which accounts they manage. */
export async function verifiedOrganizationDomains(
  db: Executor,
  organizationIds: readonly string[],
): Promise<{ organizationId: string; domain: string }[]> {
  if (organizationIds.length === 0) return [];
  return db
    .select({
      organizationId: organizationDomains.organizationId,
      domain: organizationDomains.domain,
    })
    .from(organizationDomains)
    .where(
      and(
        inArray(organizationDomains.organizationId, [...organizationIds]),
        sql`${organizationDomains.verifiedAt} is not null`,
      ),
    );
}

/**
 * The timed disables whose end has passed and that nobody announced yet, each claimed once
 * across replicas: the caller sends user.enabled for what it gets back. Better Auth clears an
 * ended disable only at the next sign-in, so `banned` stays true and announced ends pile up:
 * they're left out before the limit, or they'd fill every batch. ON CONFLICT settles races.
 */
export async function claimDisableLapses(
  db: Executor,
  now: Date,
  limit = 100,
): Promise<{ userId: string; endsAt: Date }[]> {
  const result = await db.execute(sql`
    insert into ${webhookDisableLapses} (user_id, ends_at)
    select ${users.id}, ${users.banExpires} from ${users}
    where ${users.banned} and ${users.banExpires} is not null
      and ${users.banExpires} <= ${now.toISOString()}::timestamptz
      and not exists (
        select 1 from ${webhookDisableLapses} l
        where l.user_id = ${users.id} and l.ends_at = ${users.banExpires}
      )
    order by ${users.banExpires}
    limit ${limit}
    on conflict do nothing
    returning user_id, ends_at
  `);
  const rows = (result as unknown as { rows: { user_id: string; ends_at: string | Date }[] }).rows;
  return rows.map((row) => ({
    userId: row.user_id,
    endsAt: new Date(row.ends_at),
  }));
}

/** Its deliveries go with it. True if it was there. */
export async function deleteWebhook(db: Executor, id: string): Promise<boolean> {
  const rows = await db.delete(webhooks).where(eq(webhooks.id, id)).returning({ id: webhooks.id });
  return rows.length > 0;
}

export type WebhookDeliveryRow = Pick<
  WebhookDeliveryRecord,
  | "id"
  | "eventType"
  | "status"
  | "attempts"
  | "lastStatus"
  | "lastProblem"
  | "createdAt"
  | "deliveredAt"
  | "nextAttemptAt"
>;

type WebhookDeliveryRecord = typeof webhookDeliveries.$inferSelect;

/** A webhook's deliveries, newest first. */
export async function listWebhookDeliveries(
  db: Executor,
  webhookId: string,
  page: { limit: number; offset: number },
): Promise<WebhookDeliveryRow[]> {
  return db
    .select({
      id: webhookDeliveries.id,
      eventType: webhookDeliveries.eventType,
      status: webhookDeliveries.status,
      attempts: webhookDeliveries.attempts,
      lastStatus: webhookDeliveries.lastStatus,
      lastProblem: webhookDeliveries.lastProblem,
      createdAt: webhookDeliveries.createdAt,
      deliveredAt: webhookDeliveries.deliveredAt,
      nextAttemptAt: webhookDeliveries.nextAttemptAt,
    })
    .from(webhookDeliveries)
    .where(eq(webhookDeliveries.webhookId, webhookId))
    .orderBy(sql`${webhookDeliveries.createdAt} desc`, webhookDeliveries.id)
    .limit(page.limit)
    .offset(page.offset);
}

export async function countWebhookDeliveries(db: Executor, webhookId: string): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(webhookDeliveries)
    .where(eq(webhookDeliveries.webhookId, webhookId));
  return row?.count ?? 0;
}

/**
 * Sends a delivery again from its first attempt, with the same `jti`: one waiting for a retry
 * goes now. Not one being sent this minute. True if it was this webhook's and could go.
 */
export async function resendWebhookDelivery(
  db: Executor,
  delivery: { webhookId: string; id: string },
  now = new Date(),
): Promise<boolean> {
  const rows = await db
    .update(webhookDeliveries)
    .set({
      status: "pending",
      attempts: 0,
      nextAttemptAt: now,
      claimedUntil: null,
      deliveredAt: null,
      lastStatus: null,
      lastProblem: null,
    })
    .where(
      and(
        eq(webhookDeliveries.id, delivery.id),
        eq(webhookDeliveries.webhookId, delivery.webhookId),
        or(isNull(webhookDeliveries.claimedUntil), lt(webhookDeliveries.claimedUntil, now)),
      ),
    )
    .returning({ id: webhookDeliveries.id });
  return rows.length > 0;
}
