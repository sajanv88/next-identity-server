import { beforeAll, describe, expect, it } from "vitest";
import { verifications } from "../schema/verifications";
import { createTestDb } from "../testing/pglite";
import { createEmailLink, findEmailLink } from "./email-links";

type TestDb = Awaited<ReturnType<typeof createTestDb>>;

const now = new Date("2026-12-31T12:00:00Z");
const minutes = (n: number) => new Date(now.getTime() + n * 60_000);

describe("email links", () => {
  let db: TestDb;

  beforeAll(async () => {
    db = await createTestDb();
  });

  it("finds a link by its key until it expires, as often as it's opened", async () => {
    await createEmailLink(db, { keyHash: "k1", value: "sealed", expiresAt: minutes(5) }, now);
    expect(await findEmailLink(db, "k1", now)).toBe("sealed");
    expect(await findEmailLink(db, "k1", minutes(4))).toBe("sealed");
    expect(await findEmailLink(db, "k1", minutes(5))).toBeUndefined();
    expect(await findEmailLink(db, "k2", now)).toBeUndefined();
  });

  it("drops expired links, and leaves Better Auth's own rows alone", async () => {
    await db.insert(verifications).values({ identifier: "k3", value: "x", expiresAt: minutes(-1) });
    await createEmailLink(db, { keyHash: "old", value: "a", expiresAt: minutes(1) }, now);
    await createEmailLink(db, { keyHash: "new", value: "b", expiresAt: minutes(10) }, minutes(2));
    const identifiers = (await db.select().from(verifications)).map((row) => row.identifier);
    expect(identifiers).toContain("k3");
    expect(identifiers).toContain("email-link:new");
    expect(identifiers).not.toContain("email-link:old");
  });

  it("isn't found under Better Auth's identifier without the prefix", async () => {
    await db
      .insert(verifications)
      .values({ identifier: "plain", value: "y", expiresAt: minutes(9) });
    expect(await findEmailLink(db, "plain", now)).toBeUndefined();
  });
});
