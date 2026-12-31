import { and, eq, gt, like, lte } from "drizzle-orm";
import type { Executor } from "../executor";
import { verifications } from "../schema/verifications";

// Short links in emails, kept beside Better Auth's own rows in `verifications` under a prefix of
// their own. The caller hashes the key and encrypts the address; these only store and find them.

const PREFIX = "email-link:";

export type NewEmailLink = { keyHash: string; value: string; expiresAt: Date };

async function dropExpired(db: Executor, now: Date): Promise<void> {
  await db
    .delete(verifications)
    .where(and(like(verifications.identifier, `${PREFIX}%`), lte(verifications.expiresAt, now)));
}

/** Stores a short link, and drops the ones that expired. */
export async function createEmailLink(
  db: Executor,
  link: NewEmailLink,
  now: Date = new Date(),
): Promise<void> {
  await dropExpired(db, now);
  await db.insert(verifications).values({
    identifier: `${PREFIX}${link.keyHash}`,
    value: link.value,
    expiresAt: link.expiresAt,
  });
}

/**
 * A short link's stored value, until it expires. Not used up: a mail app's link check may open it
 * first, and the address behind it is what's used once.
 */
export async function findEmailLink(
  db: Executor,
  keyHash: string,
  now: Date = new Date(),
): Promise<string | undefined> {
  const [row] = await db
    .select({ value: verifications.value })
    .from(verifications)
    .where(
      and(eq(verifications.identifier, `${PREFIX}${keyHash}`), gt(verifications.expiresAt, now)),
    )
    .limit(1);
  return row?.value;
}
