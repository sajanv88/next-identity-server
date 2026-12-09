import { beforeEach, describe, expect, it } from "vitest";
import { users } from "../schema/users";
import { createTestDb } from "../testing/pglite";
import {
  addTrustedOrigin,
  countTrustedOrigins,
  listTrustedOrigins,
  removeTrustedOrigin,
  trustedOriginValues,
} from "./trusted-origins";

type TestDb = Awaited<ReturnType<typeof createTestDb>>;

describe("trusted origins", () => {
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

  it("adds an origin once, and lists it with who added it", async () => {
    const added = await addTrustedOrigin(db, {
      origin: "https://billing.example.com",
      label: "Billing app",
      createdBy: adminId,
    });
    expect(added).toEqual({ status: "added", id: expect.any(String) });
    expect(
      await addTrustedOrigin(db, {
        origin: "https://billing.example.com",
        label: null,
        createdBy: adminId,
      }),
    ).toEqual({ status: "duplicate" });

    expect(await listTrustedOrigins(db)).toEqual([
      {
        id: added.status === "added" ? added.id : "",
        origin: "https://billing.example.com",
        label: "Billing app",
        createdBy: { name: "Ada Admin", email: "ada@example.com" },
        createdAt: expect.any(Date),
      },
    ]);
    expect(await trustedOriginValues(db)).toEqual(["https://billing.example.com"]);
    expect(await countTrustedOrigins(db)).toBe(1);
  });

  it("keeps an origin when the admin who added it is deleted", async () => {
    await addTrustedOrigin(db, {
      origin: "https://a.example.com",
      label: null,
      createdBy: adminId,
    });
    await db.delete(users);
    const [listed] = await listTrustedOrigins(db);
    expect(listed).toMatchObject({ origin: "https://a.example.com", createdBy: null });
  });

  it("removes one by id, and says which origin it was", async () => {
    const added = await addTrustedOrigin(db, {
      origin: "https://a.example.com",
      label: null,
      createdBy: adminId,
    });
    if (added.status !== "added") throw new Error("not added");
    expect(await removeTrustedOrigin(db, added.id)).toBe("https://a.example.com");
    expect(await removeTrustedOrigin(db, added.id)).toBeNull();
    expect(await countTrustedOrigins(db)).toBe(0);
  });
});
