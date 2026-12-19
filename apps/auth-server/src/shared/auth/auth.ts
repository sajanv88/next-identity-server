import "server-only";
import {
  db,
  getPlatformClientId,
  syncSelfRegisteredClientResources,
  trustedOriginValues,
} from "@repo/db";
import { env } from "@/shared/config/env";
import { sendEmailInBackground } from "@/shared/email";
import { getLocaleSettingsCache } from "@/shared/i18n/settings-cache";
import { type Auth, createAuth } from "./auth-config";
import { scheduleUnusedRegistrationCleanup } from "./client-registration";
import { createPlatformClient, type PlatformClient } from "./platform-client";
import { type AddedOrigins, createAddedOrigins } from "./trusted-origins";

export type { Auth } from "./auth-config";

let instance: Auth | undefined;

// Next bundles route handlers (/api/auth/*) apart from server components and actions, so a
// module's own variable would be one copy per bundle, and clearing the actions' copy would leave
// the API's stale. One per process, on globalThis, under a key nothing else uses.
const ADDED_ORIGINS_KEY = Symbol.for("auth-server.added-origins");
const PLATFORM_CLIENT_KEY = Symbol.for("auth-server.platform-client");
const processWide = globalThis as typeof globalThis & {
  [ADDED_ORIGINS_KEY]?: AddedOrigins;
  [PLATFORM_CLIENT_KEY]?: PlatformClient;
};

/**
 * The origins admins added, as this process's Better Auth reads them: the trusted origins screen
 * clears it after a change, so the change applies in this process at once, and in other
 * replicas within the TTL.
 */
export function getAddedOrigins(): AddedOrigins {
  processWide[ADDED_ORIGINS_KEY] ??= createAddedOrigins(() => trustedOriginValues(db));
  return processWide[ADDED_ORIGINS_KEY];
}

/** The platform's client as the organization API reads it; the admin screen clears it. */
export function getPlatformClient(): PlatformClient {
  processWide[PLATFORM_CLIENT_KEY] ??= createPlatformClient(() => getPlatformClientId(db));
  return processWide[PLATFORM_CLIENT_KEY];
}

/**
 * The app's Better Auth instance, created on first use. Not at import: `next build` loads route
 * modules, and must never need runtime secrets or a database.
 */
export function getAuth(): Auth {
  if (!instance) {
    const settings = env();
    instance = createAuth({
      env: settings,
      database: db,
      sendEmail: sendEmailInBackground,
      addedOrigins: getAddedOrigins(),
      localeSettings: getLocaleSettingsCache(),
      platformClient: getPlatformClient(),
    });
    // The MCP servers are settings: on start, the APIs of every client that registered itself
    // (a metadata document, a registration) are made those. Not awaited; a failure is logged
    // and the next start tries again.
    syncSelfRegisteredClientResources(db, settings.oauth.mcpResources).catch((error: unknown) =>
      console.error("auth: syncing the MCP servers' clients failed", error),
    );
    // Registered clients nobody used in a week go, now and hourly (client-registration.ts).
    scheduleUnusedRegistrationCleanup(db);
  }
  return instance;
}
