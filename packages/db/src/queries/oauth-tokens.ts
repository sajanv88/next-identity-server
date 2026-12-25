import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Executor } from "../executor";
import { oauthAccessTokens } from "../schema/oauth-access-tokens";
import { oauthRefreshTokens } from "../schema/oauth-refresh-tokens";
import { verifications } from "../schema/verifications";

// Revoking every token apps hold for a user. @better-auth/oauth-provider revokes the tokens of
// a session when it ends, but keeps refresh tokens with `offline_access` (they're meant to
// outlive the sign-in), and has no call to revoke a user's tokens across apps. Marked revoked
// the way the plugin marks them, not deleted: the plugin refuses a revoked token, and a reused
// one still trips its replay check.

/** Whether a verification's value is the plugin's authorization code for the user and client. */
function isCodeFor(value: string, userId: string, clientId: string | undefined): boolean {
  let code: unknown;
  try {
    code = JSON.parse(value);
  } catch {
    return false;
  }
  if (typeof code !== "object" || code === null) return false;
  const { type, userId: owner, query } = code as Record<string, unknown>;
  if (type !== "authorization_code" || owner !== userId) return false;
  if (clientId === undefined) return true;
  return (
    typeof query === "object" &&
    query !== null &&
    (query as Record<string, unknown>).client_id === clientId
  );
}

/**
 * Deletes the user's authorization codes not yet exchanged, for one client or all of them. The
 * plugin keeps each as a `verifications` row whose value is JSON naming the user and the client,
 * and refuses a code whose row is gone. The rows are picked by text and read with JSON.parse,
 * as the plugin reads them: Postgres's jsonb refuses some values JSON.parse takes (a `\u0000`
 * in the app's `state`), which would leave that code in place.
 */
export async function deleteAuthorizationCodes(
  db: Executor,
  userId: string,
  clientId?: string,
): Promise<void> {
  const candidates = await db
    .select({ id: verifications.id, value: verifications.value })
    .from(verifications)
    .where(
      sql`position('authorization_code' in ${verifications.value}) > 0 and position(${userId} in ${verifications.value}) > 0`,
    );
  const ids = candidates
    .filter((row) => isCodeFor(row.value, userId, clientId))
    .map((row) => row.id);
  if (ids.length > 0) await db.delete(verifications).where(inArray(verifications.id, ids));
}

/** Marks every live access and refresh token of the user revoked. Returns how many. */
export async function revokeUserOAuthTokens(
  db: Executor,
  userId: string,
  now: Date = new Date(),
): Promise<number> {
  return db.transaction(async (tx) => {
    // Codes first: one exchanged after this point finds nothing to exchange.
    await deleteAuthorizationCodes(tx, userId);
    const refresh = await tx
      .update(oauthRefreshTokens)
      .set({ revoked: now })
      .where(and(eq(oauthRefreshTokens.userId, userId), isNull(oauthRefreshTokens.revoked)))
      .returning({ id: oauthRefreshTokens.id });
    const access = await tx
      .update(oauthAccessTokens)
      .set({ revoked: now })
      .where(and(eq(oauthAccessTokens.userId, userId), isNull(oauthAccessTokens.revoked)))
      .returning({ id: oauthAccessTokens.id });
    return refresh.length + access.length;
  });
}

export type StoredAccessToken = {
  userId: string | null;
  clientId: string;
  sessionId: string | null;
  scopes: string[];
  resources: string[];
  revoked: Date | null;
};

/** An opaque access token, by the value the plugin stores (its hash). */
export async function storedAccessToken(
  db: Executor,
  storedToken: string,
): Promise<StoredAccessToken | undefined> {
  const [row] = await db
    .select({
      userId: oauthAccessTokens.userId,
      clientId: oauthAccessTokens.clientId,
      sessionId: oauthAccessTokens.sessionId,
      scopes: oauthAccessTokens.scopes,
      resources: oauthAccessTokens.resources,
      revoked: oauthAccessTokens.revoked,
    })
    .from(oauthAccessTokens)
    .where(eq(oauthAccessTokens.token, storedToken));
  return row ? { ...row, resources: row.resources ?? [] } : undefined;
}

/** Whose refresh token this is, by the value the plugin stores (its hash). */
export async function storedRefreshToken(
  db: Executor,
  storedToken: string,
): Promise<
  { userId: string; clientId: string; sessionId: string | null; revoked: Date | null } | undefined
> {
  const [row] = await db
    .select({
      userId: oauthRefreshTokens.userId,
      clientId: oauthRefreshTokens.clientId,
      sessionId: oauthRefreshTokens.sessionId,
      revoked: oauthRefreshTokens.revoked,
    })
    .from(oauthRefreshTokens)
    .where(eq(oauthRefreshTokens.token, storedToken));
  return row;
}
