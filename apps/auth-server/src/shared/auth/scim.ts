import {
  queueAfterTransactionHook,
  tryGetCurrentAuthEndpointContext,
} from "@better-auth/core/context";
import { type SCIMIdentityResolutionContext, scim } from "@better-auth/scim";
import { deleteUnconfirmedUser, type Executor, emailInSsoDomains, userStatus } from "@repo/db";
import type { BetterAuthPlugin } from "better-auth";
import { APIError } from "better-auth/api";
import type { ServerEnv } from "@/shared/config/env";
import { accountDisabledTemplate, accountEnabledTemplate, type EmailContent } from "@/shared/email";
import type { LocaleSettingsCache } from "@/shared/i18n/locale-settings";
import { accountLocale } from "@/shared/i18n/negotiate";
import { emitAccountAction } from "@/shared/webhooks/account-events";
import type { WebhookEvents } from "@/shared/webhooks/emitter";
import { AUTH_PAGES } from "./auth-pages";

const SCIM_ERROR_SCHEMA = "urn:ietf:params:scim:api:messages:2.0:Error";

type Defined<T> = { [K in keyof T]-?: Exclude<T[K], undefined> };

type Reader = Pick<SCIMIdentityResolutionContext["database"], "findMany" | "findOne">;

type UserRow = {
  id: string;
  email: string;
  name?: string | null;
  emailVerified: boolean;
  role?: string | null;
  banned?: boolean | null;
  banExpires?: Date | null;
  locale?: string | null;
  directoryOff?: boolean | null;
  directoryOffBy?: string | null;
};

export type DirectorySyncDeps = {
  env: Pick<ServerEnv, "betterAuthUrl" | "appName" | "emailLogoUrl" | "scim">;
  database: Executor;
  /** createAuth's sendEmail: renders and sends after the response. */
  sendEmail: (to: string, email: Promise<EmailContent>) => void;
  localeSettings: LocaleSettingsCache;
  webhooks: WebhookEvents;
};

function refuse(detail: string): APIError {
  const error = new APIError("FORBIDDEN", { schemas: [SCIM_ERROR_SCHEMA], status: "403", detail });
  error.message = detail;
  return error;
}

async function verifiedDomains(database: Reader, organizationId: string): Promise<string[]> {
  const rows = await database.findMany<{ domain: string; verifiedAt: Date | null }>({
    model: "organizationDomain",
    where: [{ field: "organizationId", value: organizationId }],
  });
  return rows.filter((row) => row.verifiedAt !== null).map((row) => row.domain);
}

/** Whether an organization's directory may manage this account: at its domains, not an admin. */
async function assertManaged(
  database: Reader,
  organizationId: string,
  user: Pick<UserRow, "email" | "role">,
) {
  if (user.role === "admin") throw refuse("An admin's account isn't managed by a directory.");
  if (!emailInSsoDomains(user.email, await verifiedDomains(database, organizationId))) {
    throw refuse("The email isn't at one of the organization's verified domains.");
  }
}

/** The organization of the SCIM connection this request came through. */
function requestOrganization(): string | undefined {
  const context = tryGetCurrentAuthEndpointContext()?.context as
    | { scimConnection?: { provisioningDomainId?: string } }
    | undefined;
  return context?.scimConnection?.provisioningDomainId;
}

/** Whether another organization's directory has the account, or deleted it and keeps its say. */
async function inAnotherDirectory(database: Reader, userId: string, organizationId: string) {
  for (const model of ["scimUser", "scimIdentityTombstone"]) {
    const rows = await database.findMany<{ provisioningDomainId: string }>({
      model,
      where: [{ field: "userId", value: userId }],
    });
    if (rows.some((row) => row.provisioningDomainId !== organizationId)) return true;
  }
  return false;
}

/**
 * Directory sync (SCIM 2.0) for organizations, with SCIM=true. A connection's
 * `provisioningDomainId` is its organization's id, and it reaches only that organization's
 * managed accounts: an email at its verified domains, never an admin's. Deactivating disables
 * the account; reactivating enables it only when the directory was the one that disabled it.
 */
export function directorySync({
  env,
  database: db,
  sendEmail,
  localeSettings,
  webhooks,
}: DirectorySyncDeps) {
  if (!env.scim) return [];

  async function notify(user: UserRow, enabled: boolean) {
    const locale = accountLocale(user.locale, await localeSettings.get());
    const brand = { appName: env.appName, logoUrl: env.emailLogoUrl, locale, byDirectory: true };
    sendEmail(
      user.email,
      enabled
        ? accountEnabledTemplate({ ...brand, loginUrl: `${env.betterAuthUrl}${AUTH_PAGES.login}` })
        : accountDisabledTemplate(brand),
    );
  }

  const tables: BetterAuthPlugin = {
    id: "scim-directory-tables",
    schema: {
      user: {
        fields: {
          directoryOff: {
            type: "boolean",
            required: false,
            defaultValue: false,
            input: false,
            returned: false,
          },
          directoryOffBy: { type: "string", required: false, input: false, returned: false },
        },
      },
      organizationDomain: {
        fields: {
          organizationId: { type: "string", required: true },
          domain: { type: "string", required: true },
          verifiedAt: { type: "date", required: false },
        },
      },
      adminAction: {
        fields: {
          action: { type: "string", required: true },
          targetUserId: { type: "string", required: true },
          organizationId: { type: "string", required: false },
          byDirectory: { type: "boolean", required: false },
          detail: { type: "string", required: false },
          createdAt: { type: "date", required: true },
        },
      },
    },
  };

  const plugin = scim({
    connections: [],
    managedConnections: { credentialHashSecret: env.scim.tokenSecret },
    compatibility: { microsoftEntra: { acceptLegacyGroupSchema: true } },
    identity: {
      async resolveUser({ provisioningDomainId, resource }, { database }) {
        const email = resource.primaryEmail.toLowerCase();
        const existing = await database.findOne<UserRow>({
          model: "user",
          where: [{ field: "email", value: email }],
        });
        await assertManaged(database, provisioningDomainId, existing ?? { email });
        // Nobody proved this address, so whoever signed up with it doesn't keep it: the
        // directory's account replaces it. Linking it would hand the company's account over.
        if (
          existing &&
          !existing.emailVerified &&
          (await deleteUnconfirmedUser(db, {
            userId: existing.id,
            organizationId: provisioningDomainId,
          }))
        ) {
          await emitAccountAction(
            webhooks,
            {
              action: "user.delete",
              targetUserId: existing.id,
              organizationId: provisioningDomainId,
            },
            {
              email: existing.email,
              emailVerified: false,
              name: existing.name ?? "",
              role: existing.role ?? undefined,
            },
          );
          return { action: "create" };
        }
        if (!existing) return { action: "create" };
        // One directory per account: a parent domain and a subdomain can be two organizations'.
        if (
          (existing.directoryOffBy && existing.directoryOffBy !== provisioningDomainId) ||
          (await inAnotherDirectory(database, existing.id, provisioningDomainId))
        ) {
          throw refuse("Another organization's directory has this account.");
        }
        return { action: "link", userId: existing.id, profile: "manage" };
      },

      async reconcileUser({ userId, active, sources }, { database }) {
        const user = await database.findOne<UserRow>({
          model: "user",
          where: [{ field: "id", value: userId }],
        });
        if (!user) return;
        // Also when no source is left (a DELETE): a directory never acts on an admin's account.
        if (user.role === "admin") throw refuse("An admin's account isn't managed by a directory.");
        const organizations = [...new Set(sources.map((source) => source.provisioningDomainId))];
        // The request's own organization, also on a DELETE, which leaves no source.
        const organizationId = requestOrganization() ?? organizations[0] ?? null;
        for (const checked of new Set([
          ...organizations,
          ...(organizationId ? [organizationId] : []),
        ])) {
          await assertManaged(database, checked, user);
        }
        const now = new Date();
        // The directory's own say, whoever's disable is in force: the platform can't lift it.
        // Another organization's off stays where it is (it can't be linked here while that
        // stands, so this is only ever a guard).
        const offElsewhere = !!user.directoryOffBy && user.directoryOffBy !== organizationId;
        const off = offElsewhere ? true : !active;
        const offBy = offElsewhere ? user.directoryOffBy : off ? organizationId : null;
        if (
          !user.emailVerified ||
          (user.directoryOff ?? false) !== off ||
          (user.directoryOffBy ?? null) !== offBy
        ) {
          await database.update({
            model: "user",
            where: [{ field: "id", value: userId }],
            update: {
              emailVerified: true,
              directoryOff: off,
              directoryOffBy: offBy,
              updatedAt: now,
            },
          });
        }

        const disabled =
          userStatus({
            banned: user.banned ?? false,
            banExpires: user.banExpires ?? null,
            emailVerified: true,
          }) === "disabled";
        const end = disabled ? (user.banExpires ?? null) : null;

        if (!active) {
          if (disabled && !end) return;
          // Off until the directory says otherwise: someone's timed disable mustn't lapse first.
          // Its end is kept in the record, to put back when the directory turns it on again.
          await database.update({
            model: "user",
            where: [{ field: "id", value: userId }],
            update: disabled
              ? { banExpires: null, updatedAt: now }
              : { banned: true, banReason: null, banExpires: null, updatedAt: now },
          });
          for (const model of ["oauthRefreshToken", "oauthAccessToken"]) {
            await database.updateMany({
              model,
              where: [
                { field: "userId", value: userId },
                { field: "revoked", value: null },
              ],
              update: { revoked: now },
            });
          }
          await database.create({
            model: "adminAction",
            data: {
              action: "user.disable",
              targetUserId: userId,
              organizationId,
              byDirectory: true,
              detail: end?.toISOString() ?? null,
              createdAt: now,
            },
          });
          if (!disabled) {
            await queueAfterTransactionHook(() => notify(user, false), {
              onError: () => undefined,
            });
          }
          await queueAfterTransactionHook(
            async () =>
              emitAccountAction(webhooks, {
                action: "user.disable",
                targetUserId: userId,
                organizationId: organizationId ?? undefined,
                byDirectory: true,
              }),
            { onError: () => undefined },
          );
          return;
        }

        if (!disabled || end) return;
        const [latestDisable] = await database.findMany<{
          byDirectory: boolean;
          organizationId: string | null;
          detail: string | null;
        }>({
          model: "adminAction",
          where: [
            { field: "targetUserId", value: userId },
            { field: "action", value: "user.disable" },
          ],
          sortBy: { field: "createdAt", direction: "desc" },
          limit: 1,
        });
        // Only this organization's directory lifts its own disable, not another's.
        if (
          offElsewhere ||
          !latestDisable?.byDirectory ||
          latestDisable.organizationId !== organizationId
        ) {
          return;
        }
        const earlierEnd = latestDisable.detail ? new Date(latestDisable.detail) : null;
        if (earlierEnd && earlierEnd > now) {
          await database.update({
            model: "user",
            where: [{ field: "id", value: userId }],
            update: { banExpires: earlierEnd, updatedAt: now },
          });
          await queueAfterTransactionHook(
            async () =>
              emitAccountAction(webhooks, {
                action: "user.disable",
                targetUserId: userId,
                organizationId: organizationId ?? undefined,
                detail: earlierEnd.toISOString(),
              }),
            { onError: () => undefined },
          );
          return;
        }
        await database.update({
          model: "user",
          where: [{ field: "id", value: userId }],
          update: { banned: false, banReason: null, banExpires: null, updatedAt: now },
        });
        await database.create({
          model: "adminAction",
          data: {
            action: "user.enable",
            targetUserId: userId,
            organizationId,
            byDirectory: true,
            createdAt: now,
          },
        });
        await queueAfterTransactionHook(() => notify(user, true), { onError: () => undefined });
        await queueAfterTransactionHook(
          async () =>
            emitAccountAction(webhooks, {
              action: "user.enable",
              targetUserId: userId,
              organizationId: organizationId ?? undefined,
              byDirectory: true,
            }),
          { onError: () => undefined },
        );
      },
    },
  });

  // Managed connections are always on, so their tables are always in the schema; the plugin's
  // type marks them optional, which exactOptionalPropertyTypes won't take as a plugin schema.
  return [
    tables,
    plugin as Omit<typeof plugin, "schema"> & {
      schema: Defined<NonNullable<typeof plugin.schema>>;
    },
  ];
}
