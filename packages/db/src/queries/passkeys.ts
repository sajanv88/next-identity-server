import { count, desc, eq } from "drizzle-orm";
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
