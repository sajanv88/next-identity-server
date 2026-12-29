import "server-only";
import {
  countOAuthClients,
  countOrganizations,
  countPendingManagementRequests,
  countSsoProviders,
  countTrustedOrigins,
  countUsers,
  countWebhooks,
  type Executor,
} from "@repo/db";
import { LOCALE_INFO, type LocaleSettings } from "@/shared/i18n/locales";

/** What the overview's cards count. `requests` is undefined while the management API is off. */
export type AdminOverviewCounts = {
  users: { total: number; disabled: number };
  organizations: number;
  requests: number | undefined;
  clients: number;
  origins: { deployment: number; added: number };
  webhooks: { total: number; on: boolean };
  sso: { total: number; ready: number };
  languages: { enabled: number; defaultName: string };
};

/** Every count at once: each is one small query. */
export async function adminOverviewCounts(
  database: Executor,
  settings: {
    managementApi: boolean;
    deploymentOrigins: number;
    locales: LocaleSettings;
    webhooksOn: boolean;
  },
  now: Date = new Date(),
): Promise<AdminOverviewCounts> {
  const [users, disabled, requests, clients, added, sso, organizations, webhooks] =
    await Promise.all([
      countUsers(database, { now }),
      countUsers(database, { status: "disabled", now }),
      settings.managementApi ? countPendingManagementRequests(database) : undefined,
      countOAuthClients(database),
      countTrustedOrigins(database),
      countSsoProviders(database),
      countOrganizations(database),
      countWebhooks(database),
    ]);
  return {
    users: { total: users, disabled },
    organizations,
    requests,
    clients,
    origins: { deployment: settings.deploymentOrigins, added },
    webhooks: { total: webhooks, on: settings.webhooksOn },
    sso,
    languages: {
      enabled: settings.locales.enabled.length,
      defaultName: LOCALE_INFO[settings.locales.defaultLocale].englishName,
    },
  };
}
