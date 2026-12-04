import { sql } from "drizzle-orm";
import { index, pgEnum, snakeCase, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, timestamptz } from "./_columns";
import { users } from "./users";

// What a service may ask the management API to do to an account. A closed set: a new kind of
// request is a deliberate change, with a migration.
export const managementRequestAction = pgEnum("management_request_action", [
  "user.sign_out",
  "user.disable",
  "user.enable",
]);

// pending until an admin decides; then approved (and done), denied, or failed (approved, but
// it couldn't be done, `problem` says why). A pending request past `expires_at` counts as
// expired and is marked so the next time requests are written.
export const managementRequestStatus = pgEnum("management_request_status", [
  "pending",
  "approved",
  "denied",
  "expired",
  "failed",
]);

// What services asked the management API to do, waiting for an admin, and what came of it.
// Nothing happens to an account until an admin approves. Not one of Better Auth's tables.
// A request goes with its account (the history in admin_actions stays); a service that's
// deleted leaves its requests, which can then no longer be approved.
export const managementRequests = snakeCase.table(
  "management_requests",
  {
    id: uuid().primaryKey().defaultRandom(),
    action: managementRequestAction().notNull(),
    targetUserId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    clientId: text().notNull(),
    // For user.disable: when the account opens again; null is until an admin enables it.
    disableUntil: timestamptz(),
    // Why, as the service wrote it, for the admins. Never shown to the person.
    reason: text(),
    status: managementRequestStatus().notNull().default("pending"),
    // What the deciding admin wrote, which the service sees.
    note: text(),
    // Why an approved request couldn't be done: a fixed word.
    problem: text(),
    decidedByUserId: uuid().references(() => users.id, { onDelete: "set null" }),
    decidedAt: timestamptz(),
    expiresAt: timestamptz().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    // One pending request per service, action and account: asking again returns it.
    uniqueIndex("management_requests_pending_key")
      .on(t.clientId, t.action, t.targetUserId)
      .where(sql`${t.status} = 'pending'`),
    index("management_requests_status_created_at_idx").on(t.status, t.createdAt),
    index("management_requests_target_user_id_idx").on(t.targetUserId),
  ],
);

export type ManagementRequest = typeof managementRequests.$inferSelect;
export type ManagementRequestAction = (typeof managementRequestAction.enumValues)[number];
export type ManagementRequestStatus = (typeof managementRequestStatus.enumValues)[number];
