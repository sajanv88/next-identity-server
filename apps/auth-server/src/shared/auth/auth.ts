import "server-only";
import { db, syncSelfRegisteredClientResources } from "@repo/db";
import { env } from "@/shared/config/env";
import { sendEmailInBackground } from "@/shared/email";
import { type Auth, createAuth } from "./auth-config";
import { scheduleUnusedRegistrationCleanup } from "./client-registration";

export type { Auth } from "./auth-config";

let instance: Auth | undefined;

/**
 * The app's Better Auth instance, created on first use. Not at import: `next build` loads route
 * modules, and must never need runtime secrets or a database.
 */
export function getAuth(): Auth {
  if (!instance) {
    const settings = env();
    instance = createAuth({ env: settings, database: db, sendEmail: sendEmailInBackground });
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
