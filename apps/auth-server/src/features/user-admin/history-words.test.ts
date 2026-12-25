import { describe, expect, it } from "vitest";
import { titleOf } from "./history-words";
import type { HistoryEntry } from "./types";

const entry = (action: HistoryEntry["action"], detail: string | null, app?: string) => ({
  id: "h1",
  action,
  detail,
  by: "Grace Hopper",
  at: "2026-12-25T09:00:00Z",
  app,
});

describe("the history's titles", () => {
  it("reads detail only for the entry's own action", () => {
    // A client id that is no date: it was read as one for every entry, and broke the history.
    expect(
      titleOf(entry("user.grant_remove", "https://claude.ai/oauth/client", "Claude Code")),
    ).toBe("Removed Claude Code's access");
    expect(titleOf(entry("user.grant_remove", "gone-client"))).toBe("Removed an app's access");
    expect(titleOf(entry("user.role", "admin"))).toBe("Made an admin");
  });

  it("says when a disabled account opens again, or that it waits for an admin", () => {
    expect(titleOf(entry("user.disable", "2027-01-03T00:00:00.000Z"))).toBe(
      "Disabled until Jan 3, 2027, 12:00 AM UTC",
    );
    expect(titleOf(entry("user.disable", null))).toBe("Disabled until an admin enables it");
    expect(titleOf(entry("user.disable", "not a date"))).toBe("Disabled until an admin enables it");
  });
});
