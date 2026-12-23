import { boolean, index, integer, snakeCase, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt } from "./_columns";
import { users } from "./users";

// Better Auth passkey plugin, model "passkey": one WebAuthn credential of a user. The public key
// is base64; credential ids are unique across authenticators, so a lookup finds one row. `rpId`
// is ours: the domain it was made for, so a server whose domain changed can say so at start.
export const passkeys = snakeCase.table(
  "passkeys",
  {
    id: uuid().primaryKey().defaultRandom(),
    name: text(),
    publicKey: text().notNull(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    credentialID: text("credential_id").notNull(),
    counter: integer().notNull(),
    deviceType: text().notNull(),
    backedUp: boolean().notNull(),
    transports: text(),
    aaguid: text(),
    rpId: text(),
    createdAt: createdAt(),
  },
  (t) => [
    index("passkeys_user_id_idx").on(t.userId),
    uniqueIndex("passkeys_credential_id_key").on(t.credentialID),
  ],
);
