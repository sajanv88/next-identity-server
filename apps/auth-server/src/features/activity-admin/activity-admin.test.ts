import type { ActivityRow } from "@repo/db";
import * as v from "valibot";
import { describe, expect, it } from "vitest";
import { activityHref } from "./paths";
import { ActivityQuerySchema } from "./schemas/activity";
import { describeEvent, toActivityItem } from "./server/words";

const row = (overrides: Partial<ActivityRow>): ActivityRow => ({
  id: "e1",
  at: new Date("2026-12-25T09:00:00Z"),
  type: "token_issued",
  userId: null,
  clientId: null,
  organizationId: null,
  resources: [],
  scopes: [],
  outcome: "ok",
  detail: null,
  actorClientId: null,
  ip: null,
  userAgent: null,
  userName: null,
  userEmail: null,
  clientName: null,
  clientRowId: null,
  ...overrides,
});

describe("the activity screen's query", () => {
  it("takes each part that's right and leaves out each that isn't", () => {
    expect(
      v.parse(ActivityQuerySchema, {
        type: "token_refused",
        user: "not-an-id",
        email: " Ada@Example.com ",
        app: "https://claude.ai/oauth/claude-code-client-metadata",
        outcome: "maybe",
        from: "2026-12-01",
        to: "2026-13-40",
      }),
    ).toEqual({
      type: "token_refused",
      user: undefined,
      email: "ada@example.com",
      app: "https://claude.ai/oauth/claude-code-client-metadata",
      outcome: undefined,
      from: new Date("2026-12-01T00:00:00Z"),
      to: undefined,
    });
    expect(v.parse(ActivityQuerySchema, { type: "drop_table" }).type).toBeUndefined();
  });

  it("links to a filter and a page, and to the screen's own address without one", () => {
    expect(activityHref({})).toBe("/admin/activity");
    expect(activityHref({ app: "a b", outcome: "refused", page: 2 })).toBe(
      "/admin/activity?app=a+b&outcome=refused&page=2",
    );
    expect(activityHref({ user: "u1", page: 1 })).toBe("/admin/activity?user=u1");
  });
});

describe("how events are shown", () => {
  it("says what happened and how, in fixed words", () => {
    expect(describeEvent({ type: "sign_in", detail: "pwd otp mfa" })).toEqual({
      what: "Signed in",
      how: "With password and authenticator code",
    });
    expect(describeEvent({ type: "token_refused", detail: "refresh_token" })).toEqual({
      what: "Token refused",
      how: "By refresh",
    });
    expect(describeEvent({ type: "sign_in_failed", detail: "two-factor.verify-totp" }).how).toBe(
      "At the authenticator code",
    );
    expect(describeEvent({ type: "sign_out", detail: "something new" }).how).toBeUndefined();
  });

  it("names the person and the app while they exist, and says so when they don't", () => {
    const kept = toActivityItem(
      row({
        userId: "u1",
        userName: "Ada",
        userEmail: "ada@example.com",
        clientId: "claude",
        clientName: "Claude Code",
        clientRowId: "r1",
      }),
    );
    expect(kept.person).toEqual({
      kind: "account",
      id: "u1",
      name: "Ada",
      email: "ada@example.com",
    });
    expect(kept.app).toEqual({ clientId: "claude", name: "Claude Code", rowId: "r1" });
    expect(kept.refusal).toBeUndefined();

    const gone = toActivityItem(
      row({ userId: "u2", clientId: "deleted-client", outcome: "invalid_target" }),
    );
    expect(gone.person).toEqual({ kind: "deleted" });
    expect(gone.app).toEqual({
      clientId: "deleted-client",
      name: "deleted-client",
      rowId: undefined,
    });
    expect(gone.refusal).toBe("invalid_target");

    expect(toActivityItem(row({})).person).toEqual({ kind: "none" });
  });
});
