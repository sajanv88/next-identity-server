import "server-only";
import {
  db,
  getPlatformClientId,
  getWebhookSettings as readWebhookSettings,
  syncSelfRegisteredClientResources,
  trustedOriginValues,
  twoFactorRequiredDomains,
} from "@repo/db";
import type { CachedRead } from "@/shared/config/cached-read";
import { env } from "@/shared/config/env";
import { sendEmailInBackground } from "@/shared/email";
import { getLocaleSettingsCache } from "@/shared/i18n/settings-cache";
import {
  createWebhookSender,
  scheduleWebhookCleanup,
  scheduleWebhookSending,
  type WebhookSender,
} from "@/shared/webhooks/delivery";
import { createWebhookEvents, type WebhookEvents } from "@/shared/webhooks/emitter";
import { scheduleDisableLapses } from "@/shared/webhooks/lapses";
import { createWebhookSettings } from "@/shared/webhooks/settings";
import { webhookTransport } from "@/shared/webhooks/transport";
import { scheduleActivityCleanup } from "./activity";
import { type Auth, createAuth } from "./auth-config";
import { scheduleUnusedRegistrationCleanup } from "./client-registration";
import { warnAboutPasskeysElsewhere } from "./passkeys";
import { createPlatformClient, type PlatformClient } from "./platform-client";
import { type AddedOrigins, createAddedOrigins } from "./trusted-origins";
import {
  createTwoFactorDomains,
  type TwoFactorDomains,
  twoFactorPolicyOf,
} from "./two-factor-domains";
import type { TwoFactorPolicy } from "./two-factor-policy";

export type { Auth } from "./auth-config";

let instance: Auth | undefined;

// Next bundles route handlers (/api/auth/*) apart from server components and actions, so a
// module's own variable would be one copy per bundle, and clearing the actions' copy would leave
// the API's stale. One per process, on globalThis, under a key nothing else uses.
const ADDED_ORIGINS_KEY = Symbol.for("auth-server.added-origins");
const PLATFORM_CLIENT_KEY = Symbol.for("auth-server.platform-client");
const TWO_FACTOR_DOMAINS_KEY = Symbol.for("auth-server.two-factor-domains");
const WEBHOOK_SETTINGS_KEY = Symbol.for("auth-server.webhook-settings");
const WEBHOOK_EVENTS_KEY = Symbol.for("auth-server.webhook-events");
const WEBHOOK_SENDER_KEY = Symbol.for("auth-server.webhook-sender");
const processWide = globalThis as typeof globalThis & {
  [ADDED_ORIGINS_KEY]?: AddedOrigins;
  [PLATFORM_CLIENT_KEY]?: PlatformClient;
  [TWO_FACTOR_DOMAINS_KEY]?: TwoFactorDomains;
  [WEBHOOK_SETTINGS_KEY]?: CachedRead<boolean>;
  [WEBHOOK_EVENTS_KEY]?: WebhookEvents;
  [WEBHOOK_SENDER_KEY]?: WebhookSender;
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

/** The domains whose managed accounts must have two-factor; changing the setting clears it. */
export function getTwoFactorDomains(): TwoFactorDomains {
  processWide[TWO_FACTOR_DOMAINS_KEY] ??= createTwoFactorDomains(() =>
    twoFactorRequiredDomains(db),
  );
  return processWide[TWO_FACTOR_DOMAINS_KEY];
}

/** Whether webhooks are on; the webhooks screen clears it after a change. */
export function getWebhookSettings(): CachedRead<boolean> {
  processWide[WEBHOOK_SETTINGS_KEY] ??= createWebhookSettings(() => readWebhookSettings(db));
  return processWide[WEBHOOK_SETTINGS_KEY];
}

/**
 * What sends deliveries in this process: one, whichever bundle asks, so a kick reaches it and
 * it runs on one timer. Started (with its clean-up) the first time it's asked for.
 */
export function getWebhookSender(): WebhookSender {
  if (!processWide[WEBHOOK_SENDER_KEY]) {
    const settings = env();
    const sender = createWebhookSender({
      database: db,
      env: settings,
      enabled: getWebhookSettings(),
      sign: async (event) => (await getAuth().api.signSecurityEvent({ body: event })).token,
      send: webhookTransport(settings),
      sendEmail: sendEmailInBackground,
    });
    processWide[WEBHOOK_SENDER_KEY] = sender;
    scheduleWebhookSending(sender);
    scheduleWebhookCleanup(db);
  }
  return processWide[WEBHOOK_SENDER_KEY];
}

/** Where events go, from Better Auth and the server actions alike. */
export function getWebhookEvents(): WebhookEvents {
  processWide[WEBHOOK_EVENTS_KEY] ??= createWebhookEvents({
    database: db,
    enabled: getWebhookSettings(),
    onQueued: () => getWebhookSender().kick(),
  });
  return processWide[WEBHOOK_EVENTS_KEY];
}

/** The two-factor policy now, for this server's pages and actions. */
export function getTwoFactorPolicy(): Promise<TwoFactorPolicy> {
  return twoFactorPolicyOf(env().twoFactorRequiredForAdmins, getTwoFactorDomains());
}

/**
 * The app's Better Auth instance, created on first use. Not at import: `next build` loads route
 * modules, and must never need runtime secrets or a database.
 */
/**
 * Ends the sessions an organization's policies no longer allow, after a change that tightened
 * them: through Better Auth, so apps get back-channel logout.
 */
export async function endOrganizationPolicySessions(organizationId: string): Promise<void> {
  await getAuth().api.endOrganizationPolicySessions({ body: { organizationId } });
}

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
      twoFactorDomains: getTwoFactorDomains(),
      webhooks: getWebhookEvents(),
    });
    // The MCP servers are settings: on start, the APIs of every client that registered itself
    // (a metadata document, a registration) are made those. Not awaited; a failure is logged
    // and the next start tries again.
    syncSelfRegisteredClientResources(db, settings.oauth.mcpResources).catch((error: unknown) =>
      console.error("auth: syncing the MCP servers' clients failed", error),
    );
    // Registered clients nobody used in a week go, now and hourly (client-registration.ts).
    scheduleUnusedRegistrationCleanup(db, getWebhookEvents());
    // Activity older than ACTIVITY_RETENTION_DAYS goes, now and hourly (activity.ts).
    scheduleActivityCleanup(db, settings.activityRetentionDays);
    // Deliveries due now and every 10 seconds; older than 30 days go (shared/webhooks).
    getWebhookSender();
    // Timed disables that have ended are announced as user.enabled, now and every minute.
    scheduleDisableLapses(db, getWebhookEvents());
    if (settings.passkeys) {
      warnAboutPasskeysElsewhere(db, settings.passkeys.rpId).catch((error: unknown) =>
        console.error("auth: checking the passkeys' domain failed", error),
      );
    }
  }
  return instance;
}
