import { index, integer, snakeCase, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, timestamptz } from "./_columns";

// RFC 7591 initial access tokens: what a client sends, as a Bearer token, to register itself
// at /oauth2/register when CLIENT_REGISTRATION is "token". Admins create them on the client
// screen and hand them over; each is shown once. Not one of Better Auth's tables: the plugin
// asks the server to check a token (`validateInitialAccessToken`), and keeps nothing itself.
// Only the token's SHA-256 is stored. A token stops working when it expires, or once it has
// registered `maxRegistrations` clients; an admin revokes one by deleting it.
export const clientRegistrationTokens = snakeCase.table(
  "client_registration_tokens",
  {
    id: uuid().primaryKey().defaultRandom(),
    // What the admin called it: who or what it's for. Not secret.
    name: text().notNull(),
    tokenHash: text().notNull(),
    maxRegistrations: integer().notNull(),
    registrations: integer().notNull().default(0),
    expiresAt: timestamptz().notNull(),
    lastUsedAt: timestamptz(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("client_registration_tokens_token_hash_key").on(t.tokenHash),
    index("client_registration_tokens_created_at_idx").on(t.createdAt),
  ],
);

export type ClientRegistrationToken = typeof clientRegistrationTokens.$inferSelect;
