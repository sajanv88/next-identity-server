import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { users } from "../schema/users";
import { createTestDb } from "../testing/pglite";
import { getLocaleSettings, saveLocaleSettings } from "./locale-settings";
import { getUserSecurityByEmail, setUserLocale } from "./users";

type TestDb = Awaited<ReturnType<typeof createTestDb>>;

describe("languages", () => {
  let db: TestDb;
  let adminId: string;

  beforeEach(async () => {
    db = await createTestDb();
    const [admin] = await db
      .insert(users)
      .values({ name: "Ada Admin", email: "ada@example.com", role: "admin" })
      .returning({ id: users.id });
    if (!admin) throw new Error("no admin");
    adminId = admin.id;
  });

  it("has no settings until an admin saves some, then keeps one row", async () => {
    expect(await getLocaleSettings(db)).toBeUndefined();
    await saveLocaleSettings(db, {
      enabled: ["en", "nl"],
      defaultLocale: "en",
      updatedBy: adminId,
    });
    expect(await getLocaleSettings(db)).toEqual({
      enabled: ["en", "nl"],
      defaultLocale: "en",
      updatedBy: adminId,
      updatedAt: expect.any(Date),
    });
    await saveLocaleSettings(db, {
      enabled: ["nl", "ta"],
      defaultLocale: "ta",
      updatedBy: adminId,
    });
    expect(await getLocaleSettings(db)).toMatchObject({
      enabled: ["nl", "ta"],
      defaultLocale: "ta",
    });
  });

  it("keeps the settings when the admin who saved them is deleted", async () => {
    await saveLocaleSettings(db, { enabled: ["en"], defaultLocale: "en", updatedBy: adminId });
    await db.delete(users).where(eq(users.id, adminId));
    expect(await getLocaleSettings(db)).toMatchObject({ enabled: ["en"], updatedBy: null });
  });

  it("sets and clears a person's language", async () => {
    expect(await getUserSecurityByEmail(db, "ada@example.com")).toMatchObject({ locale: null });
    expect(await setUserLocale(db, adminId, "ta")).toBe(true);
    expect(await getUserSecurityByEmail(db, "ada@example.com")).toMatchObject({ locale: "ta" });
    expect(await setUserLocale(db, adminId, null)).toBe(true);
    expect(await getUserSecurityByEmail(db, "ada@example.com")).toMatchObject({ locale: null });
    expect(await setUserLocale(db, crypto.randomUUID(), "nl")).toBe(false);
  });
});
