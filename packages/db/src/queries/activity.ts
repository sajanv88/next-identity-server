import { and, count, desc, eq, gte, inArray, lt, ne, type SQL, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Executor } from "../executor";
import {
  type ActivityEvent,
  type ActivityEventType,
  activityEvents,
  activityEventType,
} from "../schema/activity-events";
import { oauthClients } from "../schema/oauth-clients";
import { ssoProviders } from "../schema/sso-providers";
import { users } from "../schema/users";

export const ACTIVITY_EVENT_TYPES: readonly ActivityEventType[] = activityEventType.enumValues;

export type NewActivityEvent = {
  type: ActivityEventType;
  userId?: string | null | undefined;
  clientId?: string | null | undefined;
  organizationId?: string | null | undefined;
  resources?: readonly string[] | undefined;
  scopes?: readonly string[] | undefined;
  outcome: string;
  detail?: string | null | undefined;
  actorClientId?: string | null | undefined;
  previousUserId?: string | null | undefined;
  ip?: string | null | undefined;
  userAgent?: string | null | undefined;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Control characters out: Postgres refuses NUL in text, which would lose the whole event.
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching them is the point
const CONTROL = /[\u0000-\u001f\u007f]/g;

const clip = (value: string | null | undefined, length: number) =>
  value ? value.replace(CONTROL, "").slice(0, length) || null : null;

// A refused request's lists are what the caller sent: kept short and few. Anything else is what
// the server granted, kept whole up to a bound no grant reaches. Dropped entries are counted.
function list(values: readonly string[] | undefined, refused: boolean): string[] {
  const [count, length] = refused ? [10, 256] : [100, 2048];
  const kept = [
    ...new Set((values ?? []).map((value) => value.replace(CONTROL, "").slice(0, length))),
  ].filter(Boolean);
  return kept.length > count ? [...kept.slice(0, count), `(${kept.length - count} more)`] : kept;
}

const uuidOrNull = (value: string | null | undefined) => (value && UUID.test(value) ? value : null);

export async function recordActivity(db: Executor, events: NewActivityEvent[]): Promise<void> {
  if (events.length === 0) return;
  await db.insert(activityEvents).values(
    events.map((event) => {
      const refused = (event.outcome || "ok") !== "ok";
      return {
        type: event.type,
        userId: uuidOrNull(event.userId),
        clientId: clip(event.clientId, 2048),
        organizationId: uuidOrNull(event.organizationId),
        resources: list(event.resources, refused),
        scopes: list(event.scopes, refused),
        outcome: clip(event.outcome, 64) ?? "ok",
        detail: clip(event.detail, 128),
        actorClientId: clip(event.actorClientId, 2048),
        previousUserId: uuidOrNull(event.previousUserId),
        ip: clip(event.ip, 64),
        userAgent: clip(event.userAgent, 256),
      };
    }),
  );
}

export type ActivityFilter = {
  types?: readonly ActivityEventType[] | undefined;
  userId?: string | undefined;
  clientId?: string | undefined;
  /** `ok`, or `refused` for every other outcome. */
  outcome?: "ok" | "refused" | undefined;
  from?: Date | undefined;
  /** Exclusive. */
  to?: Date | undefined;
};

export type ActivityRow = ActivityEvent & {
  userName: string | null;
  userEmail: string | null;
  clientName: string | null;
  /** The client's row, for its admin page, while it exists. */
  clientRowId: string | null;
  /** For account_switched: the person switched from, while the account exists. */
  previousUserName: string | null;
  previousUserEmail: string | null;
};

const previousUsers = alias(users, "previous_users");

function where(filter: ActivityFilter): SQL | undefined {
  const conditions: SQL[] = [];
  if (filter.types && filter.types.length > 0) {
    conditions.push(inArray(activityEvents.type, [...filter.types]));
  }
  if (filter.userId) {
    if (!UUID.test(filter.userId)) return sql`false`;
    conditions.push(eq(activityEvents.userId, filter.userId));
  }
  if (filter.clientId) conditions.push(eq(activityEvents.clientId, filter.clientId));
  if (filter.outcome === "ok") conditions.push(eq(activityEvents.outcome, "ok"));
  if (filter.outcome === "refused") conditions.push(ne(activityEvents.outcome, "ok"));
  if (filter.from) conditions.push(gte(activityEvents.at, filter.from));
  if (filter.to) conditions.push(lt(activityEvents.at, filter.to));
  return conditions.length > 0 ? and(...conditions) : undefined;
}

export async function listActivity(
  db: Executor,
  filter: ActivityFilter,
  page: { limit: number; offset?: number },
): Promise<ActivityRow[]> {
  return db
    .select({
      id: activityEvents.id,
      at: activityEvents.at,
      type: activityEvents.type,
      userId: activityEvents.userId,
      clientId: activityEvents.clientId,
      organizationId: activityEvents.organizationId,
      resources: activityEvents.resources,
      scopes: activityEvents.scopes,
      outcome: activityEvents.outcome,
      detail: activityEvents.detail,
      actorClientId: activityEvents.actorClientId,
      previousUserId: activityEvents.previousUserId,
      ip: activityEvents.ip,
      userAgent: activityEvents.userAgent,
      userName: users.name,
      userEmail: users.email,
      clientName: oauthClients.name,
      clientRowId: oauthClients.id,
      previousUserName: previousUsers.name,
      previousUserEmail: previousUsers.email,
    })
    .from(activityEvents)
    .leftJoin(users, eq(users.id, activityEvents.userId))
    .leftJoin(oauthClients, eq(oauthClients.clientId, activityEvents.clientId))
    .leftJoin(previousUsers, eq(previousUsers.id, activityEvents.previousUserId))
    .where(where(filter))
    .orderBy(desc(activityEvents.at), desc(activityEvents.id))
    .limit(page.limit)
    .offset(page.offset ?? 0);
}

export async function countActivity(db: Executor, filter: ActivityFilter): Promise<number> {
  const [row] = await db.select({ count: count() }).from(activityEvents).where(where(filter));
  return row?.count ?? 0;
}

/** Deletes up to `batch` events from before `cutoff`; how many went. */
export async function deleteActivityBefore(
  db: Executor,
  cutoff: Date,
  batch = 5000,
): Promise<number> {
  const oldest = db
    .select({ id: activityEvents.id })
    .from(activityEvents)
    .where(lt(activityEvents.at, cutoff))
    .limit(batch);
  const deleted = await db
    .delete(activityEvents)
    .where(inArray(activityEvents.id, oldest))
    .returning({ id: activityEvents.id });
  return deleted.length;
}

export async function ssoProviderOrganization(
  db: Executor,
  providerId: string,
): Promise<string | undefined> {
  const [row] = await db
    .select({ organizationId: ssoProviders.organizationId })
    .from(ssoProviders)
    .where(eq(ssoProviders.providerId, providerId));
  return row?.organizationId ?? undefined;
}
