import "server-only";
import {
  countOAuthClients,
  countPendingManagementRequests,
  countSsoProviders,
  countTrustedOrigins,
  countUsers,
  type Executor,
} from "@repo/db";

/** What the overview's cards count. `requests` is undefined while the management API is off. */
export type AdminOverviewCounts = {
  users: { total: number; disabled: number };
  requests: number | undefined;
  clients: number;
  origins: { deployment: number; added: number };
  sso: { total: number; ready: number };
};

/** Every count at once: each is one small query. */
export async function adminOverviewCounts(
  database: Executor,
  settings: { managementApi: boolean; deploymentOrigins: number },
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
  };
}
