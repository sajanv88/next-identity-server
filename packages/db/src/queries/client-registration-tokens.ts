import { and, desc, eq, gt, lt, sql } from "drizzle-orm";
import type { Executor } from "../executor";
import { clientRegistrationTokens } from "../schema/client-registration-tokens";

// Initial access tokens for dynamic client registration (RFC 7591 §3). The caller hashes the
// token: only its SHA-256 reaches the database, and a lookup by that hash reveals nothing about
// the token through its timing.

/** A token as the admin list shows it. Never the hash. */
export type ClientRegistrationTokenSummary = {
  id: string;
  name: string;
  maxRegistrations: number;
  registrations: number;
  expiresAt: Date;
  lastUsedAt: Date | null;
  createdAt: Date;
};

const summary = {
  id: clientRegistrationTokens.id,
  name: clientRegistrationTokens.name,
  maxRegistrations: clientRegistrationTokens.maxRegistrations,
  registrations: clientRegistrationTokens.registrations,
  expiresAt: clientRegistrationTokens.expiresAt,
  lastUsedAt: clientRegistrationTokens.lastUsedAt,
  createdAt: clientRegistrationTokens.createdAt,
};

export type NewClientRegistrationToken = {
  name: string;
  /** The token's SHA-256, hex. */
  tokenHash: string;
  maxRegistrations: number;
  expiresAt: Date;
};

export async function createClientRegistrationToken(
  db: Executor,
  token: NewClientRegistrationToken,
): Promise<ClientRegistrationTokenSummary> {
  const [created] = await db.insert(clientRegistrationTokens).values(token).returning(summary);
  if (!created) throw new Error("The registration token wasn't stored.");
  return created;
}

/** Every token, newest first (at most 100): used up and expired ones too, until deleted. */
export async function listClientRegistrationTokens(
  db: Executor,
): Promise<ClientRegistrationTokenSummary[]> {
  return db
    .select(summary)
    .from(clientRegistrationTokens)
    .orderBy(desc(clientRegistrationTokens.createdAt), desc(clientRegistrationTokens.id))
    .limit(100);
}

/** Revokes a token. False when there's none with this id. */
export async function deleteClientRegistrationToken(db: Executor, id: string): Promise<boolean> {
  const deleted = await db
    .delete(clientRegistrationTokens)
    .where(eq(clientRegistrationTokens.id, id))
    .returning({ id: clientRegistrationTokens.id });
  return deleted.length > 0;
}

/**
 * Spends one registration of the token with this hash, if it hasn't expired or been used up:
 * one statement, so two registrations at once can't both take its last one. False otherwise,
 * and for a hash no token has.
 */
export async function useClientRegistrationToken(
  db: Executor,
  tokenHash: string,
  now: Date = new Date(),
): Promise<boolean> {
  const used = await db
    .update(clientRegistrationTokens)
    .set({
      registrations: sql`${clientRegistrationTokens.registrations} + 1`,
      lastUsedAt: now,
    })
    .where(
      and(
        eq(clientRegistrationTokens.tokenHash, tokenHash),
        gt(clientRegistrationTokens.expiresAt, now),
        lt(clientRegistrationTokens.registrations, clientRegistrationTokens.maxRegistrations),
      ),
    )
    .returning({ id: clientRegistrationTokens.id });
  return used.length > 0;
}
