// The trusted-origins feature against the real auth configuration (PGlite): its form rules, and
// the server functions its actions call.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { APP_ORIGIN, BASE_URL, createHarness, testEnv } from "@/shared/auth/test-harness";
import { MAX_ADDED_ORIGINS } from "@/shared/auth/trusted-origins";
import { parseForm } from "@/shared/validation/field-errors";
import { AddOriginSchema } from "./schemas/origin";
import { addOrigin, type OriginDeps, removeOrigin, trustedOriginsList } from "./server/origins";

type Harness = Awaited<ReturnType<typeof createHarness>>;

describe("the add-origin form", () => {
  const parse = (origin: string, label = "") => parseForm(AddOriginSchema, { origin, label });

  it("takes a bare origin, written as Better Auth compares it, and an optional label", () => {
    expect(parse(" https://Billing.Example.com/ ", " Billing app ")).toEqual({
      ok: true,
      value: { origin: "https://billing.example.com", label: "Billing app" },
    });
    expect(parse("https://app.example.com:443")).toEqual({
      ok: true,
      value: { origin: "https://app.example.com", label: null },
    });
    expect(parse("http://localhost:3001")).toMatchObject({ ok: true });
  });

  it("refuses a path, a query, credentials, a wildcard, another scheme, and nothing", () => {
    for (const origin of [
      "https://app.example.com/login",
      "https://app.example.com?x=1",
      "https://user:pass@app.example.com",
      "https://*.example.com",
      "*",
      "ftp://app.example.com",
      "app.example.com",
      "",
    ]) {
      expect(parse(origin), origin).toMatchObject({
        ok: false,
        errors: { origin: expect.stringMatching(/^Enter an origin/) },
      });
    }
    expect(parse("https://a.example.com", "x".repeat(81))).toMatchObject({
      ok: false,
      errors: { label: "Keep the label under 80 characters." },
    });
  });
});

describe("adding and removing origins", () => {
  let h: Harness;
  let adminId: string;
  let deps: OriginDeps;

  beforeEach(async () => {
    h = await createHarness();
    const { rows } = await h.sql(
      "insert into users (name, email, role) values ('Ada Admin', 'ada@example.com', 'admin') returning id",
    );
    adminId = (rows[0] as { id: string }).id;
    deps = { db: h.database, env: testEnv, addedOrigins: h.addedOrigins, webhooks: h.webhooks };
  });

  const add = (origin: string, overrides: Partial<OriginDeps> = {}) =>
    addOrigin({ ...deps, ...overrides }, adminId, { origin, label: null });

  it("adds one, lists it after the deployment's, and clears the cache Better Auth reads", async () => {
    const clear = vi.spyOn(h.addedOrigins, "clear");
    expect(await add("https://billing.example.com")).toEqual({
      kind: "added",
      origin: "https://billing.example.com",
    });
    expect(clear).toHaveBeenCalledTimes(1);
    expect(await h.addedOrigins.get()).toEqual(["https://billing.example.com"]);

    const list = await trustedOriginsList(h.database, testEnv.trustedOrigins);
    expect(list.added).toBe(1);
    expect(list.rows).toEqual([
      { source: "deployment", origin: APP_ORIGIN },
      {
        source: "added",
        id: expect.any(String),
        origin: "https://billing.example.com",
        label: null,
        addedBy: "Ada Admin",
        addedAt: expect.any(String),
      },
    ]);
  });

  it("refuses this server's origin, the deployment's, one added already, and http in production", async () => {
    expect(await add(BASE_URL)).toEqual({ kind: "problem", problem: "own-origin" });
    expect(await add(APP_ORIGIN)).toEqual({ kind: "problem", problem: "deployment" });
    await add("https://billing.example.com");
    expect(await add("https://billing.example.com")).toEqual({
      kind: "problem",
      problem: "duplicate",
    });
    const production = { env: { ...testEnv, isProduction: true } };
    expect(await add("http://app.example.com", production)).toEqual({
      kind: "problem",
      problem: "insecure",
    });
    expect(await add("http://app.example.com")).toMatchObject({ kind: "added" });
  });

  it(`stops at ${MAX_ADDED_ORIGINS} added origins`, async () => {
    const values = Array.from(
      { length: MAX_ADDED_ORIGINS },
      (_, i) => `('https://a${i}.example.com')`,
    );
    await h.sql(`insert into trusted_origins (origin) values ${values.join(", ")}`);
    expect(await add("https://one-more.example.com")).toEqual({
      kind: "problem",
      problem: "limit",
    });
  });

  it("removes one an admin added, once", async () => {
    await add("https://billing.example.com");
    const [row] = (await trustedOriginsList(h.database, [])).rows;
    if (row?.source !== "added") throw new Error("not listed");
    const clear = vi.spyOn(h.addedOrigins, "clear");
    expect(await removeOrigin(deps, adminId, row.id)).toEqual({
      kind: "removed",
      origin: "https://billing.example.com",
    });
    expect(clear).toHaveBeenCalledTimes(1);
    expect(await h.addedOrigins.get()).toEqual([]);
    expect(await removeOrigin(deps, adminId, row.id)).toEqual({ kind: "missing" });
  });

  it("tells webhooks of an origin added and removed, and who did it", async () => {
    const { deliveries } = await h.webhookReceiver();
    await add("https://billing.example.com");
    const { rows } = await h.sql("select id from trusted_origins");
    await removeOrigin(deps, adminId, (rows[0] as { id: string }).id);
    await removeOrigin(deps, adminId, (rows[0] as { id: string }).id);

    expect((await deliveries()).map((row) => [row.event_type, row.payload])).toEqual([
      [
        "trusted_origin.added",
        expect.objectContaining({ origin: "https://billing.example.com", actor_user_id: adminId }),
      ],
      [
        "trusted_origin.removed",
        expect.objectContaining({ origin: "https://billing.example.com", actor_user_id: adminId }),
      ],
    ]);
  });
});
