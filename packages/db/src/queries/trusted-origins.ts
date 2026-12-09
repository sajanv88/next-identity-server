import { asc, count, eq } from "drizzle-orm";
import type { Executor } from "../executor";
import { trustedOrigins } from "../schema/trusted-origins";
import { users } from "../schema/users";

// The origins admins added on the trusted origins screen. The caller checks an origin first
// (a bare origin, no wildcard, not the deployment's): these only store and read them.

/** An origin as the admin screen lists it, with who added it. */
export type TrustedOriginSummary = {
  id: string;
  origin: string;
  label: string | null;
  /** The admin who added it, or null once that account is deleted. */
  createdBy: { name: string; email: string } | null;
  createdAt: Date;
};

/** Every added origin, oldest first, with who added it. */
export async function listTrustedOrigins(db: Executor): Promise<TrustedOriginSummary[]> {
  const rows = await db
    .select({
      id: trustedOrigins.id,
      origin: trustedOrigins.origin,
      label: trustedOrigins.label,
      createdAt: trustedOrigins.createdAt,
      creatorName: users.name,
      creatorEmail: users.email,
    })
    .from(trustedOrigins)
    .leftJoin(users, eq(users.id, trustedOrigins.createdBy))
    .orderBy(asc(trustedOrigins.createdAt), asc(trustedOrigins.id));
  return rows.map(({ creatorName, creatorEmail, ...row }) => ({
    ...row,
    createdBy:
      creatorName !== null && creatorEmail !== null
        ? { name: creatorName, email: creatorEmail }
        : null,
  }));
}

/** Just the origins, for Better Auth: what it trusts besides the deployment's list. */
export async function trustedOriginValues(db: Executor): Promise<string[]> {
  const rows = await db.select({ origin: trustedOrigins.origin }).from(trustedOrigins);
  return rows.map((row) => row.origin);
}

export async function countTrustedOrigins(db: Executor): Promise<number> {
  const [row] = await db.select({ n: count() }).from(trustedOrigins);
  return row?.n ?? 0;
}

export type NewTrustedOrigin = { origin: string; label: string | null; createdBy: string };

/** Adds an origin. `duplicate` when it's there already: the unique index decides, once. */
export async function addTrustedOrigin(
  db: Executor,
  origin: NewTrustedOrigin,
): Promise<{ status: "added"; id: string } | { status: "duplicate" }> {
  const [added] = await db
    .insert(trustedOrigins)
    .values(origin)
    .onConflictDoNothing({ target: trustedOrigins.origin })
    .returning({ id: trustedOrigins.id });
  return added ? { status: "added", id: added.id } : { status: "duplicate" };
}

/** Removes one. The origin it was, or null when there's none with this id. */
export async function removeTrustedOrigin(db: Executor, id: string): Promise<string | null> {
  const [removed] = await db
    .delete(trustedOrigins)
    .where(eq(trustedOrigins.id, id))
    .returning({ origin: trustedOrigins.origin });
  return removed?.origin ?? null;
}
