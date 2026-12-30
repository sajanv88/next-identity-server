import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  primaryKey,
  smallint,
  snakeCase,
  text,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, timestamptz, updatedAt } from "./_columns";
import { oauthClients } from "./oauth-clients";
import { users } from "./users";

// Whether the server sends webhooks at all: one row (id is always 1), set on /admin/webhooks.
// With no row, it doesn't. Not one of Better Auth's tables.
export const webhookSettings = snakeCase.table(
  "webhook_settings",
  {
    id: smallint().primaryKey().default(1),
    enabled: boolean().notNull().default(false),
    updatedBy: uuid().references(() => users.id, { onDelete: "set null" }),
    updatedAt: updatedAt(),
  },
  (t) => [check("webhook_settings_single_row", sql`${t.id} = 1`)],
);

// Where events go: a service client's URL, for the event types it chose. The client's ID is
// the audience of every Security Event Token sent there, and deleting the client deletes its
// webhooks.
export const webhooks = snakeCase.table(
  "webhooks",
  {
    id: uuid().primaryKey().defaultRandom(),
    clientId: text()
      .notNull()
      .references(() => oauthClients.clientId, { onDelete: "cascade" }),
    url: text().notNull(),
    events: text().array().notNull(),
    // user.* events also carry the email, whether it's verified, and the name.
    includePersonalData: boolean().notNull().default(false),
    // Account events only about accounts these organizations manage; empty for every account.
    // No foreign key: a deleted organization's id stays, so the webhook never widens to all.
    organizationIds: uuid().array().notNull().default(sql`'{}'::uuid[]`),
    enabled: boolean().notNull().default(true),
    createdBy: uuid().references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    lastDeliveredAt: timestamptz(),
    // The admins were last told a delivery here failed; one email an hour at most.
    failureNotifiedAt: timestamptz(),
  },
  (t) => [index("webhooks_client_id_idx").on(t.clientId)],
);

// pending until a 2xx (delivered), a refusal (refused), or the last retry failing (failed).
export const webhookDeliveryStatus = pgEnum("webhook_delivery_status", [
  "pending",
  "delivered",
  "refused",
  "failed",
]);

// One event for one webhook, and what came of sending it. `payload` is exactly the event
// that's signed; `jti` stays the same on every retry and on a resend.
export const webhookDeliveries = snakeCase.table(
  "webhook_deliveries",
  {
    id: uuid().primaryKey().defaultRandom(),
    webhookId: uuid()
      .notNull()
      .references(() => webhooks.id, { onDelete: "cascade" }),
    jti: uuid().notNull(),
    eventType: text().notNull(),
    payload: jsonb().$type<Record<string, unknown>>().notNull(),
    status: webhookDeliveryStatus().notNull().default("pending"),
    attempts: integer().notNull().default(0),
    // When a pending delivery is next sent.
    nextAttemptAt: timestamptz(),
    // A replica is sending it until then; past it, a replica that stopped mid-send has let go.
    claimedUntil: timestamptz(),
    lastStatus: integer(),
    // A fixed word: unreachable, timeout, rejected, refused, invalid_key.
    lastProblem: text(),
    createdAt: createdAt(),
    deliveredAt: timestamptz(),
  },
  (t) => [
    index("webhook_deliveries_due_idx").on(t.nextAttemptAt).where(sql`${t.status} = 'pending'`),
    index("webhook_deliveries_webhook_id_created_at_idx").on(t.webhookId, t.createdAt),
    index("webhook_deliveries_created_at_idx").on(t.createdAt),
  ],
);

export type Webhook = typeof webhooks.$inferSelect;
export type WebhookDelivery = typeof webhookDeliveries.$inferSelect;
export type WebhookDeliveryStatus = (typeof webhookDeliveryStatus.enumValues)[number];

// Each timed disable whose end has passed, once user.enabled was sent for it: claimed by one
// replica's sweep, so each end is announced once. Another disable later has another end.
export const webhookDisableLapses = snakeCase.table(
  "webhook_disable_lapses",
  {
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    endsAt: timestamptz().notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.endsAt] })],
);
