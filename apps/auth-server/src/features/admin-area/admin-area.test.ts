// The admin overview's counts against the real schema (PGlite).
import { describe, expect, it } from "vitest";
import { createHarness } from "@/shared/auth/test-harness";
import { adminOverviewCounts } from "./server/overview";

const ENGLISH_ONLY = { enabled: ["en" as const], defaultLocale: "en" as const };

describe("the admin overview's counts", () => {
  it("counts each area, and leaves out requests while the management API is off", async () => {
    const h = await createHarness();
    await h.sql(
      `insert into users (name, email, role, banned) values
        ('Ada Admin', 'ada@example.com', 'admin', false),
        ('Bob', 'bob@example.com', 'user', true),
        ('Cy', 'cy@example.com', 'user', false)`,
    );
    await h.sql(
      "insert into trusted_origins (origin, label) values ('https://billing.example.com', 'Billing')",
    );

    const off = await adminOverviewCounts(h.database, {
      managementApi: false,
      deploymentOrigins: 2,
      locales: { enabled: ["en", "nl"], defaultLocale: "nl" },
      webhooksOn: false,
    });
    expect(off).toEqual({
      users: { total: 3, disabled: 1 },
      organizations: 0,
      requests: undefined,
      clients: 0,
      origins: { deployment: 2, added: 1 },
      sso: { total: 0, ready: 0 },
      languages: { enabled: 2, defaultName: "Dutch" },
      webhooks: { total: 0, on: false },
    });

    const on = await adminOverviewCounts(h.database, {
      managementApi: true,
      deploymentOrigins: 0,
      locales: ENGLISH_ONLY,
      webhooksOn: true,
    });
    expect(on.requests).toBe(0);
  });

  it("counts a disabled account whose end has passed as active", async () => {
    const h = await createHarness();
    const now = new Date("2026-12-09T12:00:00Z");
    await h.sql(
      "insert into users (name, email, banned, ban_expires) values ('Dee', 'dee@example.com', true, $1)",
      [new Date("2026-12-01T00:00:00Z")],
    );
    const counts = await adminOverviewCounts(
      h.database,
      { managementApi: false, deploymentOrigins: 0, locales: ENGLISH_ONLY, webhooksOn: false },
      now,
    );
    expect(counts.users).toEqual({ total: 1, disabled: 0 });
  });
});
