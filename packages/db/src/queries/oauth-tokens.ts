import { and, eq, isNull, sql } from "drizzle-orm";
import type { Executor } from "../executor";
import { oauthAccessTokens } from "../schema/oauth-access-tokens";
import { oauthRefreshTokens } from "../schema/oauth-refresh-tokens";
import { verifications } from "../schema/verifications";

// Revoking every token apps hold for a user. @better-auth/oauth-provider revokes the tokens of
// a session when it ends, but keeps refresh tokens with `offline_access` (they're meant to
// outlive the sign-in), and has no call to revoke a user's tokens across apps. Marked revoked
// the way the plugin marks them, not deleted: the plugin refuses a revoked token, and a reused
// one still trips its replay check.

/**
 * Deletes the user's authorization codes not yet exchanged, for one client or all of them. The
 * plugin keeps each as a `verifications` row whose value is JSON naming the user and the client,
 * and refuses a code whose row is gone. Other verifications aren't JSON, so the value is only
 * read as JSON once it's known to be.
 */
export async function deleteAuthorizationCodes(
  db: Executor,
  userId: string,
  clientId?: string,
): Promise<void> {
  const code = sql`(${verifications.value}::jsonb)`;
  await db.delete(verifications).where(
    sql`case when pg_input_is_valid(${verifications.value}, 'jsonb') then (
      ${code} ->> 'type' = 'authorization_code'
      and ${code} ->> 'userId' = ${userId}
      ${clientId === undefined ? sql`` : sql`and ${code} -> 'query' ->> 'client_id' = ${clientId}`}
    ) else false end`,
  );
}

/** Marks every live access and refresh token of the user revoked. Returns how many. */
export async function revokeUserOAuthTokens(
  db: Executor,
  userId: string,
  now: Date = new Date(),
): Promise<number> {
  return db.transaction(async (tx) => {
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
    await deleteAuthorizationCodes(tx, userId);
    return refresh.length + access.length;
  });
}
