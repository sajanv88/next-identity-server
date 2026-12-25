import type { ActivityEventType, ActivityRow } from "@repo/db";
import type { ActivityItem } from "../types";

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
};

const SIGN_IN_STEPS: Record<string, string> = {
  "sign-in.email": "password",
  "two-factor.verify-totp": "authenticator code",
  "two-factor.verify-otp": "emailed code",
  "two-factor.verify-backup-code": "backup code",
  "passkey.verify-authentication": "passkey",
};

/** The event's name, and a few words on how, from the fixed words the log keeps. */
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

/** A row of the log as the admin screens show it. */
export function toActivityItem(row: ActivityRow): ActivityItem {
  const { what, how } = describeEvent(row);
  return {
    id: row.id,
    at: row.at,
    type: row.type,
    what,
    how,
    person:
      row.userId && row.userEmail
        ? { kind: "account", id: row.userId, name: row.userName ?? "", email: row.userEmail }
        : row.userId
          ? { kind: "deleted" }
          : { kind: "none" },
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
