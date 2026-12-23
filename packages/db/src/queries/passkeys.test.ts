import { beforeAll, describe, expect, it } from "vitest";
import { passkeys } from "../schema/passkeys";
import { users } from "../schema/users";
import { createTestDb } from "../testing/pglite";
import { countPasskeys, listPasskeys, passkeysForOtherRpIds } from "./passkeys";

type TestDb = Awaited<ReturnType<typeof createTestDb>>;

describe("passkeys queries", () => {
  let db: TestDb;
  let ada = "";

  const passkey = (credentialID: string, rpId: string | null) => ({
    userId: ada,
    credentialID,
    publicKey: "k",
    counter: 0,
    deviceType: "multiDevice",
    backedUp: true,
    rpId,
  });

  beforeAll(async () => {
    db = await createTestDb();
    const [row] = await db
      .insert(users)
      .values({ email: "ada@example.com", name: "Ada" })
      .returning({ id: users.id });
    ada = row?.id ?? "";
  });

  it("lists and counts an account's passkeys, without their keys", async () => {
    await db.insert(passkeys).values(passkey("a", "auth.example.com"));
    expect(await countPasskeys(db, ada)).toBe(1);
    expect(Object.keys((await listPasskeys(db, ada))[0] ?? {}).sort()).toEqual([
      "aaguid",
      "backedUp",
      "createdAt",
      "id",
      "name",
    ]);
  });

  it("finds passkeys made for another domain, giving the unrecorded ones this one", async () => {
    await db
      .insert(passkeys)
      .values([
        passkey("b", null),
        passkey("c", "old.example.com"),
        passkey("d", "old.example.com"),
      ]);
    expect(await passkeysForOtherRpIds(db, "auth.example.com")).toEqual([
      { rpId: "old.example.com", passkeys: 2 },
    ]);
    const unrecorded = await db.query.passkeys.findFirst({ where: { credentialID: "b" } });
    expect(unrecorded?.rpId).toBe("auth.example.com");
    expect(await passkeysForOtherRpIds(db, "old.example.com")).toEqual([
      { rpId: "auth.example.com", passkeys: 2 },
    ]);
  });
});
