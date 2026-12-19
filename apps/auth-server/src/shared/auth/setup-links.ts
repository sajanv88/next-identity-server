import { createHash, randomBytes } from "node:crypto";

// Setup links (plan_multi_tenant.md): the platform asks for one for an organization and gives it
// to that organization's admin, who sets up its company sign-in on SETUP_PAGE without an
// account here. Single use, for a day; opening it starts a setup session in that browser for the
// rest of the day. No imports from Next: createAuth uses it.

export const SETUP_PAGE = "/setup";

/** How long a link lasts, and with it the setup session it turns into. */
export const SETUP_LINK_HOURS = 24;

/** The setup session's cookie: only on the setup page's paths. */
export const SETUP_COOKIE = "nis-setup";

/** A link's token, or a session's: 32 random bytes. */
export function newSetupSecret(prefix: "nsl" | "nss"): string {
  return `${prefix}_${randomBytes(32).toString("base64url")}`;
}

/** What's kept of a token: its SHA-256, so the table alone opens nothing. */
export function hashSetupSecret(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

/** The link the platform hands on. */
export function setupLinkUrl(baseUrl: string, token: string): string {
  return `${baseUrl.replace(/\/+$/, "")}${SETUP_PAGE}?${new URLSearchParams({ token })}`;
}
