import { beforeEach, describe, expect, it } from "vitest";
import { createTestDb } from "../testing/pglite";
import {
  createClientRegistrationToken,
  deleteClientRegistrationToken,
  listClientRegistrationTokens,
  useClientRegistrationToken,
} from "./client-registration-tokens";

type TestDb = Awaited<ReturnType<typeof createTestDb>>;

const now = new Date("2026-11-29T12:00:00Z");
const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000);

describe("client registration tokens", () => {
  let db: TestDb;

  beforeEach(async () => {
    db = await createTestDb();
  });

  it("spends a registration at a time, up to the token's limit", async () => {
    const token = await createClientRegistrationToken(db, {
      name: "Team agents",
      tokenHash: "hash-a",
      maxRegistrations: 2,
      expiresAt: tomorrow,
    });
    expect(token).toMatchObject({ name: "Team agents", registrations: 0, lastUsedAt: null });
    expect(token).not.toHaveProperty("tokenHash");

    expect(await useClientRegistrationToken(db, "hash-a", now)).toBe(true);
    expect(await useClientRegistrationToken(db, "hash-a", now)).toBe(true);
    expect(await useClientRegistrationToken(db, "hash-a", now)).toBe(false);
    const [listed] = await listClientRegistrationTokens(db);
    expect(listed).toMatchObject({ registrations: 2, lastUsedAt: now });
  });

  it("takes the last registration once, however many ask at the same time", async () => {
    await createClientRegistrationToken(db, {
      name: "One",
      tokenHash: "hash-b",
      maxRegistrations: 1,
      expiresAt: tomorrow,
    });
    const results = await Promise.all(
      Array.from({ length: 5 }, () => useClientRegistrationToken(db, "hash-b", now)),
    );
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it("refuses an expired token, an unknown hash and a deleted token", async () => {
    const token = await createClientRegistrationToken(db, {
      name: "Short",
      tokenHash: "hash-c",
      maxRegistrations: 10,
      expiresAt: now,
    });
    expect(await useClientRegistrationToken(db, "hash-c", now)).toBe(false);
    expect(await useClientRegistrationToken(db, "nobody", now)).toBe(false);

    expect(await deleteClientRegistrationToken(db, token.id)).toBe(true);
    expect(await deleteClientRegistrationToken(db, token.id)).toBe(false);
    expect(await listClientRegistrationTokens(db)).toEqual([]);
  });
});
