import "server-only";
import { db, syncDiscoveredClientResources } from "@repo/db";
import { env } from "@/shared/config/env";
import { sendEmailInBackground } from "@/shared/email";
import { type Auth, createAuth } from "./auth-config";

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
    // The MCP servers are settings: on start, every discovered client's APIs are made those
    // (client-metadata.ts). Not awaited; a failure is logged and the next start tries again.
    syncDiscoveredClientResources(db, settings.oauth.mcpResources).catch((error: unknown) =>
      console.error("client-metadata: syncing the MCP servers failed", error),
    );
  }
  return instance;
}
