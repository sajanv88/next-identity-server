import { createHash, randomBytes } from "node:crypto";
import type { OAuthOptions, Scope } from "@better-auth/oauth-provider";
import { deleteUnusedRegisteredClients, type Executor, useClientRegistrationToken } from "@repo/db";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import type { OAuthApiConfig } from "@/shared/config/env";
import type { WebhookEvents } from "@/shared/webhooks/emitter";

// Dynamic Client Registration (RFC 7591) at POST /api/auth/oauth2/register, for MCP clients
// that register themselves instead of publishing a metadata document: Cursor today, and
// Claude and VS Code where a server has no CIMD. CLIENT_REGISTRATION turns it on: "token"
// takes an initial access token an admin created, "open" anyone (the plugin's limit of 5 a
// minute per IP stays). A registered client has no owner (the plugin's mark of a client that
// registered itself), never skips consent (the plugin refuses `skip_consent`), and gets
// tokens only for the MCP servers.

/** What every initial access token starts with, so one found in a log or a file is known. */
export const REGISTRATION_TOKEN_PREFIX = "nrt_";

/** How long a registered client may go unused before it's deleted. */
export const UNUSED_REGISTRATION_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

/** The SHA-256 of a token, as it's stored. */
export function registrationTokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** A new initial access token (256 random bits), and its hash for the database. */
export function newRegistrationToken(): { token: string; tokenHash: string } {
  const token = `${REGISTRATION_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
  return { token, tokenHash: registrationTokenHash(token) };
}

/**
 * The oauthProvider options for CLIENT_REGISTRATION. When it's on: native clients that leave
 * out `application_type` (Cursor's `cursor://` redirect, Claude Code's loopback one) are
 * checked as native ("infer"), the MCP servers are the only APIs a registration may name, and
 * in "token" mode every registration spends one use of a token.
 */
export function clientRegistrationOptions(
  oauth: OAuthApiConfig,
  database: Executor,
): Partial<OAuthOptions<Scope[]>> {
  const mode = oauth.clientRegistration;
  if (mode === "off") {
    return { allowDynamicClientRegistration: false, allowUnauthenticatedClientRegistration: false };
  }
  return {
    allowDynamicClientRegistration: true,
    allowUnauthenticatedClientRegistration: mode === "open",
    clientRegistrationDefaultApplicationType: "infer",
    clientRegistrationAllowedResources: oauth.mcpResources,
    ...(mode === "token"
      ? {
          validateInitialAccessToken: async ({ initialAccessToken, clientMetadata }) => {
            // A registered client signs people in; a service gets its client from an admin.
            // Refused before the token is spent.
            if (clientMetadata.grant_types?.includes("client_credentials")) {
              throw new APIError("BAD_REQUEST", {
                error: "invalid_client_metadata",
                error_description: "client_credentials isn't offered to registered clients",
              });
            }
            // No referenceId: the client has no owner, which marks it as registered.
            const used = await useClientRegistrationToken(
              database,
              registrationTokenHash(initialAccessToken),
            );
            return used ? {} : false;
          },
        }
      : {}),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Links every registered client to the MCP servers, inside the plugin's own registration: a
 * request without a session gets the MCP servers added to its `resources`, and the plugin
 * links them in the transaction that creates the client (only the MCP servers are allowed, so
 * a registration naming any other API is refused with invalid_target). Not the plugin's
 * `clientRegistrationDefaultResources`, which would link admin-made clients too. With a
 * session (an admin's browser), it's left as the admin sent it.
 */
export function clientRegistrationPolicy(oauth: OAuthApiConfig): BetterAuthPlugin {
  return {
    id: "client-registration-policy",
    hooks: {
      before: [
        {
          matcher: (context) =>
            oauth.clientRegistration !== "off" && context.path === "/oauth2/register",
          handler: createAuthMiddleware(async (ctx) => {
            const body: unknown = ctx.body;
            if (!isRecord(body) || (await getSessionFromCtx(ctx))) return;
            const requested = Array.isArray(body.resources) ? body.resources : [];
            return {
              context: {
                body: { ...body, resources: [...new Set([...requested, ...oauth.mcpResources])] },
              },
            };
          }),
        },
      ],
    },
  };
}

/**
 * Deletes the registered clients nobody used in UNUSED_REGISTRATION_DAYS (no consent, no
 * token): Cursor registers again on every reconnect, so most of them never are. Logs how many,
 * and sends client.deleted for each, as client.created was sent when it registered.
 */
export async function deleteUnusedRegistrations(
  database: Executor,
  now: Date = new Date(),
  webhooks?: WebhookEvents,
): Promise<number> {
  const deleted = await deleteUnusedRegisteredClients(
    database,
    new Date(now.getTime() - UNUSED_REGISTRATION_DAYS * DAY_MS),
  );
  for (const clientId of deleted) webhooks?.emit("client.deleted", { client_id: clientId });
  if (deleted.length > 0) {
    console.warn(
      `client-registration: deleted ${deleted.length} registered client(s) unused for ${UNUSED_REGISTRATION_DAYS} days`,
    );
  }
  return deleted.length;
}

/**
 * Runs the clean-up now and every hour, in this process (there's no CronJob): every replica
 * runs it, and the delete is the same whichever does. Also while CLIENT_REGISTRATION is off,
 * so what was registered while it was on goes too. The timer doesn't keep the process alive.
 */
export function scheduleUnusedRegistrationCleanup(
  database: Executor,
  webhooks?: WebhookEvents,
): void {
  const run = () =>
    void deleteUnusedRegistrations(database, new Date(), webhooks).catch((error: unknown) =>
      console.error("client-registration: deleting unused clients failed", error),
    );
  run();
  setInterval(run, HOUR_MS).unref();
}
