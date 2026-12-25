import { and, count, desc, eq, isNotNull, isNull, max, min, or, type SQL, sql } from "drizzle-orm";
import type { Executor } from "../executor";
import { oauthAccessTokens } from "../schema/oauth-access-tokens";
import { oauthClients } from "../schema/oauth-clients";
import { oauthConsents } from "../schema/oauth-consents";
import { oauthRefreshTokens } from "../schema/oauth-refresh-tokens";
import { users } from "../schema/users";
import { deleteAuthorizationCodes } from "./oauth-tokens";

// Who holds access to which app. A person has access to an app while it holds their consent
// (it can sign them in again without asking) or a refresh token that still works (it can get
// tokens without them). Tokens for an API are JWTs that aren't stored, so they can't be listed
// or recalled: they run out within the API's access lifetime.

export type OAuthGrant = {
  userId: string;
  name: string;
  email: string;
  clientId: string;
  clientName: string | null;
  /** What was granted: the consent's scopes and APIs, and those of its live tokens. */
  scopes: string[];
  resources: string[];
  /** The first consent or token. */
  grantedAt: Date;
  /** The latest token: a sign-in or a refresh. Null when it never got one that's kept. */
  lastUsedAt: Date | null;
  /** Whether it holds a refresh token that still works. */
  offline: boolean;
};

const words = (joined: string | null) => [...new Set((joined ?? "").split(" ").filter(Boolean))];

function grants(db: Executor, by: "client" | "user", id: string, now: Date) {
  const consent = db
    .select({
      userId: oauthConsents.userId,
      clientId: oauthConsents.clientId,
      grantedAt: min(oauthConsents.createdAt).as("consent_granted_at"),
      scopes: sql<string>`string_agg(array_to_string(${oauthConsents.scopes}, ' '), ' ')`.as(
        "consent_scopes",
      ),
      resources: sql<
        string | null
      >`string_agg(array_to_string(${oauthConsents.resources}, ' '), ' ')`.as("consent_resources"),
    })
    .from(oauthConsents)
    .where(by === "client" ? eq(oauthConsents.clientId, id) : eq(oauthConsents.userId, id))
    .groupBy(oauthConsents.userId, oauthConsents.clientId)
    .as("consent");

  // Revoked tokens don't count: they're what removing access, or signing out everywhere, left.
  const token = db
    .select({
      userId: oauthRefreshTokens.userId,
      clientId: oauthRefreshTokens.clientId,
      firstAt: min(oauthRefreshTokens.createdAt).as("token_first_at"),
      lastAt: max(oauthRefreshTokens.createdAt).as("token_last_at"),
      live: sql<boolean>`bool_or(${oauthRefreshTokens.rotatedAt} is null and ${oauthRefreshTokens.expiresAt} > ${now})`.as(
        "token_live",
      ),
      scopes: sql<string>`string_agg(array_to_string(${oauthRefreshTokens.scopes}, ' '), ' ')`.as(
        "token_scopes",
      ),
      resources: sql<
        string | null
      >`string_agg(array_to_string(${oauthRefreshTokens.resources}, ' '), ' ')`.as(
        "token_resources",
      ),
    })
    .from(oauthRefreshTokens)
    .where(
      and(
        by === "client" ? eq(oauthRefreshTokens.clientId, id) : eq(oauthRefreshTokens.userId, id),
        isNull(oauthRefreshTokens.revoked),
      ),
    )
    .groupBy(oauthRefreshTokens.userId, oauthRefreshTokens.clientId)
    .as("token");

  const hasAccess: SQL | undefined = or(isNotNull(consent.userId), eq(token.live, true));
  const recent = sql<Date>`greatest(${token.lastAt}, ${consent.grantedAt})`;
  return { consent, token, hasAccess, recent };
}

/** The keys a grant row is read with. */
function columns(q: ReturnType<typeof grants>) {
  return {
    userId: users.id,
    name: users.name,
    email: users.email,
    clientId: oauthClients.clientId,
    clientName: oauthClients.name,
    consentGrantedAt: q.consent.grantedAt,
    consentScopes: q.consent.scopes,
    consentResources: q.consent.resources,
    tokenFirstAt: q.token.firstAt,
    tokenLastAt: q.token.lastAt,
    tokenLive: q.token.live,
    tokenScopes: q.token.scopes,
    tokenResources: q.token.resources,
  };
}

type Row = {
  userId: string;
  name: string;
  email: string;
  clientId: string;
  clientName: string | null;
  consentGrantedAt: Date | null;
  consentScopes: string | null;
  consentResources: string | null;
  tokenFirstAt: Date | null;
  tokenLastAt: Date | null;
  tokenLive: boolean | null;
  tokenScopes: string | null;
  tokenResources: string | null;
};

function toGrant(row: Row): OAuthGrant {
  const first = [row.consentGrantedAt, row.tokenFirstAt].filter((at): at is Date => at !== null);
  return {
    userId: row.userId,
    name: row.name,
    email: row.email,
    clientId: row.clientId,
    clientName: row.clientName,
    scopes: words(`${row.consentScopes ?? ""} ${row.tokenScopes ?? ""}`),
    resources: words(`${row.consentResources ?? ""} ${row.tokenResources ?? ""}`),
    grantedAt: new Date(Math.min(...first.map((at) => at.getTime()))),
    lastUsedAt: row.tokenLastAt,
    offline: row.tokenLive === true,
  };
}

/** The people with access to a client, most recently active first, a page at a time. */
export async function listClientGrants(
  db: Executor,
  clientId: string,
  { limit, offset = 0, now = new Date() }: { limit: number; offset?: number; now?: Date },
): Promise<OAuthGrant[]> {
  const q = grants(db, "client", clientId, now);
  const rows = await db
    .select(columns(q))
    .from(users)
    .innerJoin(oauthClients, eq(oauthClients.clientId, clientId))
    .leftJoin(q.consent, eq(q.consent.userId, users.id))
    .leftJoin(q.token, eq(q.token.userId, users.id))
    .where(and(or(isNotNull(q.consent.userId), isNotNull(q.token.userId)), q.hasAccess))
    .orderBy(desc(q.recent), desc(users.id))
    .limit(Math.min(limit, 100))
    .offset(offset);
  return rows.map(toGrant);
}

export async function countClientGrants(
  db: Executor,
  clientId: string,
  now: Date = new Date(),
): Promise<number> {
  const q = grants(db, "client", clientId, now);
  const [row] = await db
    .select({ n: count() })
    .from(users)
    .leftJoin(q.consent, eq(q.consent.userId, users.id))
    .leftJoin(q.token, eq(q.token.userId, users.id))
    .where(and(or(isNotNull(q.consent.userId), isNotNull(q.token.userId)), q.hasAccess));
  return row?.n ?? 0;
}

/** The apps a person has given access, most recently active first (at most 100). */
export async function listUserGrants(
  db: Executor,
  userId: string,
  now: Date = new Date(),
): Promise<OAuthGrant[]> {
  const q = grants(db, "user", userId, now);
  const rows = await db
    .select(columns(q))
    .from(oauthClients)
    .innerJoin(users, eq(users.id, userId))
    .leftJoin(q.consent, eq(q.consent.clientId, oauthClients.clientId))
    .leftJoin(q.token, eq(q.token.clientId, oauthClients.clientId))
    .where(and(or(isNotNull(q.consent.clientId), isNotNull(q.token.clientId)), q.hasAccess))
    .orderBy(desc(q.recent), desc(oauthClients.clientId))
    .limit(100);
  return rows.map(toGrant);
}

/**
 * Takes a person's access away from one app: its consent goes, so it must ask again, its stored
 * tokens for them are revoked the way the plugin marks them, and a code it hasn't exchanged yet
 * is deleted. Returns whether it had a consent or a token.
 */
export async function removeUserGrant(
  db: Executor,
  userId: string,
  clientId: string,
  now: Date = new Date(),
): Promise<boolean> {
  return db.transaction(async (tx) => {
    // Codes first: one exchanged after this point finds nothing to exchange.
    await deleteAuthorizationCodes(tx, userId, clientId);
    const consents = await tx
      .delete(oauthConsents)
      .where(and(eq(oauthConsents.userId, userId), eq(oauthConsents.clientId, clientId)))
      .returning({ id: oauthConsents.id });
    const refresh = await tx
      .update(oauthRefreshTokens)
      .set({ revoked: now })
      .where(
        and(
          eq(oauthRefreshTokens.userId, userId),
          eq(oauthRefreshTokens.clientId, clientId),
          isNull(oauthRefreshTokens.revoked),
        ),
      )
      .returning({ id: oauthRefreshTokens.id });
    await tx
      .update(oauthAccessTokens)
      .set({ revoked: now })
      .where(
        and(
          eq(oauthAccessTokens.userId, userId),
          eq(oauthAccessTokens.clientId, clientId),
          isNull(oauthAccessTokens.revoked),
        ),
      );
    return consents.length > 0 || refresh.length > 0;
  });
}
