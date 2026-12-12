import { and, eq, lte, or } from "drizzle-orm";
import type { Executor } from "../executor";
import { type User, users } from "../schema/users";

// No business rules here: what a query does, not who may run it.
// Reads and writes Better Auth owns (sign-up, sessions, tokens) go through Better Auth.

export type UserSecurity = Pick<
  User,
  "id" | "emailVerified" | "twoFactorEnabled" | "role" | "locale"
>;

/**
 * The security-relevant flags of the user with this email, or undefined. Better Auth stores
 * emails lowercased, so the lookup is too.
 */
export async function getUserSecurityByEmail(
  db: Executor,
  email: string,
): Promise<UserSecurity | undefined> {
  return db.query.users.findFirst({
    where: { email: email.trim().toLowerCase() },
    columns: { id: true, emailVerified: true, twoFactorEnabled: true, role: true, locale: true },
  });
}

/** Marks the user's email confirmed. */
export async function confirmUserEmail(db: Executor, id: string): Promise<void> {
  await db.update(users).set({ emailVerified: true }).where(eq(users.id, id));
}

export type UserAccess = Pick<User, "role" | "emailVerified">;

/**
 * Sets a user's role and whether the email is confirmed, by email. For the local seed, which
 * makes its admin this way; the app never changes a role. Undefined if there's no such user.
 */
export async function updateUserAccess(
  db: Executor,
  email: string,
  access: UserAccess,
): Promise<UserSecurity | undefined> {
  const [user] = await db
    .update(users)
    .set(access)
    .where(eq(users.email, email.trim().toLowerCase()))
    .returning({
      id: users.id,
      emailVerified: users.emailVerified,
      twoFactorEnabled: users.twoFactorEnabled,
      role: users.role,
      locale: users.locale,
    });
  return user;
}

/**
 * Where to tell the admins something: every admin who can sign in now (confirmed, and not
 * disabled, or disabled until a time that has passed).
 */
export async function activeAdminEmails(db: Executor, now = new Date()): Promise<string[]> {
  const rows = await db
    .select({ email: users.email })
    .from(users)
    .where(
      and(
        eq(users.role, "admin"),
        eq(users.emailVerified, true),
        or(eq(users.banned, false), lte(users.banExpires, now)),
      ),
    );
  return rows.map((row) => row.email);
}

/**
 * Sets the language a person's pages and emails use, or clears it (null). The caller checks
 * the code is one the server ships. False when there's no such user.
 */
export async function setUserLocale(
  db: Executor,
  id: string,
  locale: string | null,
): Promise<boolean> {
  const updated = await db
    .update(users)
    .set({ locale })
    .where(eq(users.id, id))
    .returning({ id: users.id });
  return updated.length > 0;
}
