// Test-only helpers: a real createAuth() over a migrated PGlite database, driven through
// Better Auth's HTTP handler the way browsers and OIDC clients drive it.
import {
  createWebhook,
  getPlatformClientId,
  getWebhookSettings,
  saveWebhookSettings,
  trustedOriginValues,
  twoFactorRequiredDomains,
} from "@repo/db";
import { createTestDb } from "@repo/db/testing";
import type { ServerEnv } from "@/shared/config/env";
import type { EmailContent, EmailMessage } from "@/shared/email";
import { createWebhookEvents } from "@/shared/webhooks/emitter";
import { WEBHOOK_EVENT_TYPES } from "@/shared/webhooks/events";
import { createWebhookSettings } from "@/shared/webhooks/settings";
import { createActivityLog } from "./activity";
import { type AuthDeps, createAuth } from "./auth-config";
import { EMAIL_LINK_PATH } from "./email-links";
import { type AuthCaller, callEndpoint } from "./endpoint";
import { createPlatformClient } from "./platform-client";
import { createAddedOrigins } from "./trusted-origins";
import { createTwoFactorDomains } from "./two-factor-domains";

export const BASE_URL = "http://auth.localtest.me:3000";
export const APP_ORIGIN = "http://app.localtest.me:3001";

export const testEnv: ServerEnv = {
  nodeEnv: "test",
  isProduction: false,
  databaseUrl: "postgres://unused",
  betterAuthSecret: "q3J8v1Zx9LmT0pR7sW2yN5cB4dF6gH8kTest",
  betterAuthUrl: BASE_URL,
  cookieDomain: ".localtest.me",
  trustedOrigins: [APP_ORIGIN],
  trustedProxies: ["10.0.0.0/8"],
  email: { provider: "console", from: "Auth <no-reply@localtest.me>" },
  turnstile: undefined,
  social: {},
  oauth: {
    resources: [],
    resourceLifetimes: {},
    mcpResources: [],
    apiScopes: [],
    mcpClientHosts: { allowed: "none" },
    clientRegistration: "off",
    organizationApi: false,
  },
  tokenLifetimes: { accessToken: 10 * 60, idToken: 10 * 60, refreshToken: 30 * 24 * 60 * 60 },
  twoFactorRequiredForAdmins: false,
  passkeys: undefined,
  accountPicker: false,
  scim: undefined,
  activityRetentionDays: 90,
  appName: "Next-Identity Server",
  locales: { enabled: ["en", "nl", "ta"], defaultLocale: "en" },
  logoUrl: undefined,
  emailLogoUrl: undefined,
  legal: { privacyPolicyUrl: undefined, termsOfServiceUrl: undefined },
};

/** The APIs part of the configuration: the harness's defaults with `overrides` over them. */
export function testOAuth(overrides: Partial<ServerEnv["oauth"]> = {}): ServerEnv["oauth"] {
  return { ...testEnv.oauth, ...overrides };
}

/**
 * `overrides` change the configuration, e.g. `{ turnstile: … }` to turn the captcha on.
 * `fetchClientMetadata` plays the hosts of MCP clients' metadata documents.
 */
export async function createHarness(
  overrides: Partial<ServerEnv> = {},
  options: Pick<AuthDeps, "fetchClientMetadata" | "resolveTxt"> = {},
) {
  const database = await createTestDb();
  const emails: EmailMessage[] = [];
  // Rendered in order, after the response like the app's; each request waits for them, so a
  // test reads the email its request sent.
  let outbox: Promise<void> = Promise.resolve();
  const env = { ...testEnv, ...overrides };
  /** The app's sendEmailInBackground, for tests: `emails` has it once `settled()`. */
  const sendEmail = (to: string, email: Promise<EmailContent>) => {
    outbox = outbox.then(async () => {
      emails.push({ to, ...(await email) });
    });
  };
  // The origins admins added: tests clear it after a change, as the admin screen does.
  const addedOrigins = createAddedOrigins(() => trustedOriginValues(database));
  // The platform's client: tests clear it after choosing one, as the Organizations screen does.
  const platformClient = createPlatformClient(() => getPlatformClientId(database));
  const twoFactorDomains = createTwoFactorDomains(() => twoFactorRequiredDomains(database));
  const activityLog = createActivityLog(database);
  // Whether webhooks are on: tests clear it after turning them on, as the webhooks screen does.
  const webhookSettings = createWebhookSettings(() => getWebhookSettings(database));
  const webhooks = createWebhookEvents({ database, enabled: webhookSettings });
  const auth = createAuth({
    env,
    database,
    sendEmail,
    addedOrigins,
    platformClient,
    twoFactorDomains,
    activityLog,
    webhooks,
    ...options,
  });
  /**
   * Waits for the emails sent and the activity recorded so far, outside a request (which waits
   * by itself).
   */
  const settled = async () => {
    await webhooks.settled();
    await outbox;
    await activityLog.settled();
  };

  /** A browser: keeps cookies between requests, and always comes from the same client IP. */
  function browser(clientIp = "203.0.113.10") {
    const jar = new Map<string, string>();

    async function request(
      method: "GET" | "POST",
      path: string,
      options: {
        json?: unknown;
        form?: Record<string, string>;
        headers?: Record<string, string>;
      } = {},
    ): Promise<Response> {
      const url = path.startsWith("http") ? path : `${BASE_URL}${path}`;
      const headers = new Headers({
        origin: BASE_URL,
        // The client, then the ingress (a trusted proxy).
        "x-forwarded-for": `${clientIp}, 10.0.0.2`,
        ...options.headers,
      });
      if (jar.size > 0) {
        headers.set("cookie", [...jar].map(([name, value]) => `${name}=${value}`).join("; "));
      }
      let body: string | undefined;
      if (options.json !== undefined) {
        headers.set("content-type", "application/json");
        body = JSON.stringify(options.json);
      } else if (options.form) {
        headers.set("content-type", "application/x-www-form-urlencoded");
        body = new URLSearchParams(options.form).toString();
      }
      const response = await auth.handler(
        new Request(url, {
          method,
          headers,
          ...(body === undefined ? {} : { body }),
          redirect: "manual",
        }),
      );
      await settled();
      for (const cookie of response.headers.getSetCookie()) {
        const [pair = ""] = cookie.split(";");
        const index = pair.indexOf("=");
        const name = pair.slice(0, index);
        const value = pair.slice(index + 1);
        if (value === "" || /max-age=0/i.test(cookie)) jar.delete(name);
        else jar.set(name, value);
      }
      // An email's short link redirects to the address it stands for, which a browser follows.
      const location = response.headers.get("location");
      if (new URL(url).pathname.startsWith(EMAIL_LINK_PREFIX) && location) {
        return request("GET", new URL(location, url).toString());
      }
      return response;
    }

    /**
     * A server action's call on behalf of this browser (shared/auth/server-endpoint.ts): its
     * cookies and X-Forwarded-For go along, and the cookies Better Auth sets come back to it.
     * `forwardedFor` replaces what the ingress would send, to test forged headers.
     */
    function caller(options: { forwardedFor?: string } = {}): AuthCaller {
      return async (call) => {
        const cookie = [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
        const result = await callEndpoint(
          auth,
          BASE_URL,
          { cookie, forwardedFor: options.forwardedFor ?? `${clientIp}, 10.0.0.2` },
          call,
        );
        for (const header of result.setCookies) {
          const [pair = ""] = header.split(";");
          const index = pair.indexOf("=");
          const name = pair.slice(0, index);
          const value = pair.slice(index + 1);
          if (value === "" || /max-age=0/i.test(header)) jar.delete(name);
          else jar.set(name, value);
        }
        await settled();
        return result;
      };
    }

    return { request, jar, caller };
  }

  /** Webhooks on, or off, as an admin turns them on the webhooks screen. */
  async function turnWebhooks(enabled: boolean) {
    await saveWebhookSettings(database, { enabled, updatedBy: null });
    webhookSettings.clear();
  }

  /**
   * Turns webhooks on, with a service ("billing") whose webhook wants `events` (every event by
   * default). `deliveries()` reads what was written for it so far, oldest first.
   */
  async function webhookReceiver(
    options: { events?: readonly string[]; personal?: boolean; organizations?: string[] } = {},
  ) {
    await sql(
      "insert into oauth_clients (client_id, name, redirect_uris, grant_types, reference_id) values ('billing', 'Billing console', '{}', '{client_credentials}', 'admins') on conflict do nothing",
    );
    const webhookId = await createWebhook(database, {
      clientId: "billing",
      url: "https://billing.example.com/identity-events",
      events: options.events ?? WEBHOOK_EVENT_TYPES,
      includePersonalData: options.personal ?? false,
      organizationIds: options.organizations ?? [],
      createdBy: null,
    });
    await turnWebhooks(true);
    const deliveries = async () => {
      await settled();
      const { rows } = await sql(
        "select * from webhook_deliveries where webhook_id = $1 order by created_at, id",
        [webhookId],
      );
      return rows as WebhookDeliveryRow[];
    };
    return { webhookId, deliveries };
  }

  /** Raw SQL against the test database, for setup the app itself never does (making an admin). */
  async function sql(query: string, params: unknown[] = []) {
    return database.$client.query(query, params);
  }

  return {
    auth,
    database,
    env,
    emails,
    sendEmail,
    settled,
    browser,
    sql,
    addedOrigins,
    platformClient,
    twoFactorDomains,
    webhooks,
    webhookSettings,
    turnWebhooks,
    webhookReceiver,
    /** The address an email's short link stands for, to look at or tamper with. */
    addressBehind: async (link: string) => {
      const response = await auth.handler(new Request(link, { redirect: "manual" }));
      return response.headers.get("location") ?? "";
    },
    /** The server actions' endOrganizationPolicySessions, through this harness's auth. */
    endPolicySessions: (organizationId: string) =>
      auth.api.endOrganizationPolicySessions({ body: { organizationId } }),
  };
}

/** A webhook_deliveries row as SQL reads it. */
export type WebhookDeliveryRow = {
  id: string;
  jti: string;
  event_type: string;
  payload: Record<string, unknown>;
  status: string;
  attempts: number;
  next_attempt_at: Date | null;
  last_status: number | null;
  last_problem: string | null;
};
const EMAIL_LINK_PREFIX = `/api/auth${EMAIL_LINK_PATH}/`;

export function linkIn(email: EmailMessage | undefined): string {
  const match = email?.text.match(/https?:\/\/\S+/);
  if (!match) throw new Error("no link in the email");
  return match[0];
}
