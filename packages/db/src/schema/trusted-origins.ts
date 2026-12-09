import { index, snakeCase, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt } from "./_columns";
import { users } from "./users";

// App origins admins trust on top of the deployment's TRUSTED_ORIGINS: Better Auth lets a page
// on one post to /api/auth/* with the person's cookies, and send people back to it after
// sign-in, confirmation or a reset. Not one of Better Auth's tables: the app passes Better
// Auth these and the setting's together (trustedOrigins as a function). The setting's own
// origins are never stored here, and no wildcard is: `origin` is a bare origin, as
// `new URL(x).origin` writes it, which is the form Better Auth compares.
export const trustedOrigins = snakeCase.table(
  "trusted_origins",
  {
    id: uuid().primaryKey().defaultRandom(),
    origin: text().notNull(),
    // What it is, in the admin's words, such as "Billing app". Not secret.
    label: text(),
    // The admin who added it; a deleted admin leaves the origin with no one.
    createdBy: uuid().references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("trusted_origins_origin_key").on(t.origin),
    index("trusted_origins_created_at_idx").on(t.createdAt),
  ],
);

export type TrustedOrigin = typeof trustedOrigins.$inferSelect;
