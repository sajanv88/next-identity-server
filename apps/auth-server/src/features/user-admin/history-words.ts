import { momentFormat } from "./components/user-badges";
import type { HistoryEntry } from "./types";

/**
 * What happened, in words: the marker's color only repeats it. Only the entry's own action
 * reads `detail`, which means something different for each.
 */
export function titleOf(entry: HistoryEntry): string {
  switch (entry.action) {
    case "user.disable": {
      const until = entry.detail ? new Date(entry.detail) : undefined;
      return until && !Number.isNaN(until.getTime())
        ? `Disabled until ${momentFormat.format(until)} UTC`
        : "Disabled until an admin enables it";
    }
    case "user.enable":
      return "Enabled";
    case "user.sign_out":
      return "Signed out everywhere";
    case "user.delete":
      return "Deleted";
    case "user.role":
      return entry.detail === "admin" ? "Made an admin" : "Made a user";
    case "user.two_factor.require":
      return "Two-factor required";
    case "user.two_factor.unrequire":
      return "Two-factor no longer required";
    case "user.two_factor.reset":
      return "Two-factor reset";
    case "user.grant_remove":
      return `Removed ${entry.app ?? "an app"}'s access`;
  }
}
