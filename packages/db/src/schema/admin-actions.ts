import { boolean, index, pgEnum, snakeCase, text, uuid } from "drizzle-orm/pg-core";
import { createdAt } from "./_columns";
import { users } from "./users";

// What an admin can do to an account. A closed set, like roles: a new kind of action is a
// deliberate change, with a migration.
export const adminActionKind = pgEnum("admin_action_kind", [
  "user.disable",
  "user.enable",
  "user.sign_out",
  "user.delete",
  "user.role",
  "user.two_factor.require",
  "user.two_factor.unrequire",
  "user.two_factor.reset",
  // An app's access taken away; `detail` is its client id.
  "user.grant_remove",
]);

// Who did what to which account, and when: every admin action on a user, from the admin
// screens (and later from a service, with its client ID). Not one of Better Auth's tables.
// It holds no email, name or reason, so it can outlive the account: the target is a bare id
// without a foreign key, and an admin who is deleted leaves their rows with a null actor.
export const adminActions = snakeCase.table(
  "admin_actions",
  {
    id: uuid().primaryKey().defaultRandom(),
    action: adminActionKind().notNull(),
    targetUserId: uuid().notNull(),
    actorUserId: uuid().references(() => users.id, { onDelete: "set null" }),
    actorClientId: text(),
    // The organization a service acted for (the platform, through the organization API), and the
    // platform's own user who asked: recorded as the platform said, never trusted for anything.
    organizationId: uuid(),
    actingUser: text(),
    // The organization's directory did it, over SCIM: no admin and no client acted.
    byDirectory: boolean().notNull().default(false),
    // A fixed word or date about the action: the new role, or when a disabled account opens
    // again. Never text an admin typed.
    detail: text(),
    createdAt: createdAt(),
  },
  (t) => [
    index("admin_actions_target_user_id_created_at_idx").on(t.targetUserId, t.createdAt),
    index("admin_actions_actor_user_id_idx").on(t.actorUserId),
    index("admin_actions_organization_id_created_at_idx").on(t.organizationId, t.createdAt),
  ],
);

export type AdminAction = typeof adminActions.$inferSelect;
export type AdminActionKind = (typeof adminActionKind.enumValues)[number];
