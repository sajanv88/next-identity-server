import "server-only";
import {
  countOAuthClients,
  countPendingManagementRequests,
  countSsoProviders,
  countTrustedOrigins,
  countUsers,
  type Executor,
} from "@repo/db";
import { LOCALE_INFO, type LocaleSettings } from "@/shared/i18n/locales";

/** What the overview's cards count. `requests` is undefined while the management API is off. */
export type AdminOverviewCounts = {
  users: { total: number; disabled: number };
  requests: number | undefined;
  clients: number;
  origins: { deployment: number; added: number };
  sso: { total: number; ready: number };
  /** How many languages are on, and the default's English name. */
  languages: { enabled: number; defaultName: string };
};

/** Every count at once: each is one small query. */
export async function adminOverviewCounts(
  database: Executor,
  settings: { managementApi: boolean; deploymentOrigins: number; locales: LocaleSettings },
  now: Date = new Date(),
): Promise<AdminOverviewCounts> {
  const [users, disabled, requests, clients, added, sso] = await Promise.all([
    countUsers(database, { now }),
    countUsers(database, { status: "disabled", now }),
    settings.managementApi ? countPendingManagementRequests(database) : undefined,
    countOAuthClients(database),
    countTrustedOrigins(database),
    countSsoProviders(database),
  ]);
  return {
    users: { total: users, disabled },
    requests,
    clients,
    origins: { deployment: settings.deploymentOrigins, added },
    sso,
    languages: {
      enabled: settings.locales.enabled.length,
      defaultName: LOCALE_INFO[settings.locales.defaultLocale].englishName,
    },
  };
}
