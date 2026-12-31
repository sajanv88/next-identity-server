import { index, pgEnum, snakeCase, text, uuid } from "drizzle-orm/pg-core";
import { createdAt } from "./_columns";

export const activityEventType = pgEnum("activity_event_type", [
  "sign_in",
  "sign_in_failed",
  "sign_out",
  "consent_granted",
  "consent_denied",
  "token_issued",
  "token_refused",
  "token_revoked",
  "grant_removed",
  "account_switched",
  // Someone deleted their own account from My profile.
  "account_deleted",
]);

// What happened at sign-in and at the token endpoint, for admins. Not one of Better Auth's
// tables. No emails, names, tokens or reasons: ids, fixed words and the request's address.
// The person and the client are bare ids without foreign keys, so a row outlives both.
// Rows older than ACTIVITY_RETENTION_DAYS are deleted.
export const activityEvents = snakeCase.table(
  "activity_events",
  {
    id: uuid().primaryKey().defaultRandom(),
    at: createdAt(),
    type: activityEventType().notNull(),
    userId: uuid(),
    clientId: text(),
    // The organization of the company identity provider the session came through.
    organizationId: uuid(),
    resources: text().array().notNull().default([]),
    scopes: text().array().notNull().default([]),
    // `ok`, or the error code it was refused with.
    outcome: text().notNull(),
    // A fixed word: the grant, or how a session signed in.
    detail: text(),
    // For token exchange: the client acting for the person.
    actorClientId: text(),
    // For account_switched: the person the browser switched from.
    previousUserId: uuid(),
    ip: text(),
    userAgent: text(),
  },
  (t) => [
    index("activity_events_at_idx").on(t.at),
    index("activity_events_user_id_at_idx").on(t.userId, t.at),
    index("activity_events_client_id_at_idx").on(t.clientId, t.at),
  ],
);

export type ActivityEvent = typeof activityEvents.$inferSelect;
export type ActivityEventType = (typeof activityEventType.enumValues)[number];
