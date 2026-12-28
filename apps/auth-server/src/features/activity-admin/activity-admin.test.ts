import type { ActivityRow } from "@repo/db";
import { strFromU8, unzipSync } from "fflate";
import * as v from "valibot";
import { describe, expect, it } from "vitest";
import { activityExportHref, activityHref } from "./paths";
import { ActivityQuerySchema, parseActivityQuery } from "./schemas/activity";
import { activitySheet } from "./server/activity-sheet";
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
  previousUserId: null,
  ip: null,
  userAgent: null,
  userName: null,
  userEmail: null,
  clientName: null,
  clientRowId: null,
  previousUserName: null,
  previousUserEmail: null,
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

  it("says who a switch of account came from", () => {
    const switched = toActivityItem(
      row({
        type: "account_switched",
        userId: "u2",
        userEmail: "bob@example.com",
        previousUserId: "u1",
        previousUserName: "Ada",
        previousUserEmail: "ada@example.com",
      }),
    );
    expect([switched.what, switched.how]).toEqual(["Switched account", "From Ada"]);
    expect(switched.switchedFrom).toEqual({
      kind: "account",
      id: "u1",
      name: "Ada",
      email: "ada@example.com",
    });
    expect(toActivityItem(row({ type: "account_switched", previousUserId: "gone" })).how).toBe(
      "From a deleted account",
    );
    expect(describeEvent({ type: "sign_out", detail: "removed" }).how).toBe(
      "Removed from the browser",
    );
  });
});

describe("the export", () => {
  it("is linked with the screen's filter and no page", () => {
    expect(activityExportHref({ app: "claude", outcome: "refused" })).toBe(
      "/admin/activity/export?app=claude&outcome=refused",
    );
    expect(activityExportHref({})).toBe("/admin/activity/export");
  });

  it("reads the filter from a route handler's parameters, the first of each", () => {
    const params = new URLSearchParams("type=sign_in&type=sign_out&outcome=ok&app=");
    expect(parseActivityQuery((name) => params.getAll(name))).toMatchObject({
      type: "sign_in",
      outcome: "ok",
      app: undefined,
    });
  });

  it("is a workbook with one sheet: a header row, then a row for each event", () => {
    const items = [
      toActivityItem(
        row({
          type: "token_refused",
          userId: "u1",
          userName: "Ada <script>",
          userEmail: "ada@example.com",
          clientId: '=HYPERLINK("https://evil.example")',
          outcome: "invalid_target",
          detail: "client_credentials",
          resources: ["https://api.example.com"],
          scopes: ["read", "write"],
          ip: "203.0.113.9",
        }),
      ),
    ];
    const files = unzipSync(activitySheet(items));
    expect(Object.keys(files).sort()).toEqual([
      "[Content_Types].xml",
      "_rels/.rels",
      "xl/_rels/workbook.xml.rels",
      "xl/styles.xml",
      "xl/workbook.xml",
      "xl/worksheets/sheet1.xml",
    ]);
    const sheet = strFromU8(files["xl/worksheets/sheet1.xml"] ?? new Uint8Array());
    expect(sheet).toContain('<t xml:space="preserve">When (UTC)</t>');
    expect(sheet).toContain("Ada &lt;script&gt;");
    expect(sheet).toContain("https://api.example.com");
    expect(sheet).toContain("read write");
    expect(sheet).toContain("invalid_target");
    // A value that looks like a formula is text, never a formula.
    expect(sheet).not.toContain("<f>");
    expect(sheet).toContain("=HYPERLINK(&quot;https://evil.example&quot;)");
    // The time is a date cell: days since 30 December 1899.
    expect(sheet).toContain(
      `<c r="A2" s="2"><v>${Date.UTC(2026, 11, 25, 9) / 86_400_000 + 25_569}</v></c>`,
    );
    expect(sheet).toContain('<autoFilter ref="A1:L2"/>');
  });

  it("cuts a long cell short", () => {
    const long = toActivityItem(row({ clientId: "c".repeat(2000), scopes: ["s".repeat(256)] }));
    const sheet = strFromU8(
      unzipSync(activitySheet([long]))["xl/worksheets/sheet1.xml"] ?? new Uint8Array(),
    );
    expect(sheet).toContain(`${"c".repeat(299)}…`);
    expect(sheet).not.toContain("c".repeat(300));
  });
});
