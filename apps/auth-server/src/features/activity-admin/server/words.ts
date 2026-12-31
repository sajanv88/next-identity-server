import type { ActivityEventType, ActivityRow } from "@repo/db";
import type { ActivityItem, ActivityPerson } from "../types";

const WHAT: Record<ActivityEventType, string> = {
  sign_in: "Signed in",
  sign_in_failed: "Sign-in failed",
  sign_out: "Signed out",
  consent_granted: "Allowed an app",
  consent_denied: "Denied an app",
  token_issued: "Token issued",
  token_refused: "Token refused",
  token_revoked: "Token revoked",
  grant_removed: "Access removed",
  account_switched: "Switched account",
  account_deleted: "Deleted their account",
};

export function eventName(type: ActivityEventType): string {
  return WHAT[type];
}

const METHODS: Record<string, string> = {
  pwd: "password",
  otp: "authenticator code",
  pop: "passkey",
  fed: "another provider",
  email: "email link",
};

const GRANTS: Record<string, string> = {
  authorization_code: "At sign-in",
  refresh_token: "By refresh",
  client_credentials: "To the app itself",
  token_exchange: "By token exchange",
};

const SIGN_OUTS: Record<string, string> = {
  self: "By themselves",
  app: "From an app",
  revoked: "Session revoked",
  admin: "By an admin",
  ended: "Session ended",
  removed: "Removed from the browser",
  replaced: "Signed in again",
  deleted: "Account deleted",
};

const SIGN_IN_STEPS: Record<string, string> = {
  "sign-in.email": "password",
  "two-factor.verify-totp": "authenticator code",
  "two-factor.verify-otp": "emailed code",
  "two-factor.verify-backup-code": "backup code",
  "passkey.verify-authentication": "passkey",
};

export function describeEvent(event: { type: ActivityEventType; detail: string | null }): {
  what: string;
  how: string | undefined;
} {
  const detail = event.detail ?? "";
  const how = (() => {
    switch (event.type) {
      case "sign_in": {
        const methods = detail
          .split(" ")
          .map((method) => METHODS[method])
          .filter((method): method is string => Boolean(method));
        return methods.length > 0 ? `With ${methods.join(" and ")}` : undefined;
      }
      case "sign_in_failed":
        return SIGN_IN_STEPS[detail] ? `At the ${SIGN_IN_STEPS[detail]}` : undefined;
      case "sign_out":
        return SIGN_OUTS[detail];
      case "token_issued":
      case "token_refused":
        return GRANTS[detail];
      default:
        return undefined;
    }
  })();
  return { what: WHAT[event.type], how };
}

function personOf(id: string | null, name: string | null, email: string | null): ActivityPerson {
  if (id && email) return { kind: "account", id, name: name ?? "", email };
  return id ? { kind: "deleted" } : { kind: "none" };
}

function switchedFromText(person: ActivityPerson): string | undefined {
  if (person.kind === "account") return `From ${person.name || person.email}`;
  return person.kind === "deleted" ? "From a deleted account" : undefined;
}

export function toActivityItem(row: ActivityRow): ActivityItem {
  const { what, how } = describeEvent(row);
  const switchedFrom =
    row.type === "account_switched"
      ? personOf(row.previousUserId, row.previousUserName, row.previousUserEmail)
      : undefined;
  return {
    id: row.id,
    at: row.at,
    type: row.type,
    what,
    how: switchedFrom ? switchedFromText(switchedFrom) : how,
    person: personOf(row.userId, row.userName, row.userEmail),
    switchedFrom,
    app: row.clientId
      ? {
          clientId: row.clientId,
          name: row.clientName ?? row.clientId,
          rowId: row.clientRowId ?? undefined,
        }
      : undefined,
    resources: row.resources,
    scopes: row.scopes,
    refusal: row.outcome === "ok" ? undefined : row.outcome,
    ip: row.ip ?? undefined,
  };
}
