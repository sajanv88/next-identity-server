import { and, count, desc, eq, isNotNull, isNull, ne } from "drizzle-orm";
import type { Executor } from "../executor";
import { passkeys } from "../schema/passkeys";

// An account's passkeys, for My profile and the admin's page. Never the public key.

export type PasskeySummary = {
  id: string;
  name: string | null;
  aaguid: string | null;
  backedUp: boolean;
  createdAt: Date;
};

export async function listPasskeys(db: Executor, userId: string): Promise<PasskeySummary[]> {
  return db
    .select({
      id: passkeys.id,
      name: passkeys.name,
      aaguid: passkeys.aaguid,
      backedUp: passkeys.backedUp,
      createdAt: passkeys.createdAt,
    })
    .from(passkeys)
    .where(eq(passkeys.userId, userId))
    .orderBy(desc(passkeys.createdAt));
}

export async function countPasskeys(db: Executor, userId: string): Promise<number> {
  const [row] = await db.select({ n: count() }).from(passkeys).where(eq(passkeys.userId, userId));
  return row?.n ?? 0;
}

/**
 * Passkeys made for another domain than `rpId`, by domain: they can't sign anyone in here.
 * Passkeys from before the domain was recorded get `rpId` first.
 */
export async function passkeysForOtherRpIds(
  db: Executor,
  rpId: string,
): Promise<{ rpId: string; passkeys: number }[]> {
  await db.update(passkeys).set({ rpId }).where(isNull(passkeys.rpId));
  const rows = await db
    .select({ rpId: passkeys.rpId, passkeys: count() })
    .from(passkeys)
    .where(and(isNotNull(passkeys.rpId), ne(passkeys.rpId, rpId)))
    .groupBy(passkeys.rpId);
  return rows.map((row) => ({ rpId: row.rpId ?? "", passkeys: row.passkeys }));
}
