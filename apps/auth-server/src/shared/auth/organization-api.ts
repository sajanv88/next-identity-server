import {
  countDirectoryGroups,
  countPasskeys,
  countUsers,
  createOrganization,
  createSetupLink,
  type DirectoryGroup,
  deleteOrganization,
  deleteSsoProvider,
  directoryHasAccountOff,
  type Executor,
  emailInSsoDomains,
  endOrganizationSetupLinks,
  getDirectoryGroup,
  getOrganization,
  getUserDetail,
  getUserSecurityByEmail,
  latestAdminAction,
  listAccountDirectoryGroups,
  listDirectoryGroups,
  listUsers,
  type NewAdminAction,
  type OrganizationActionKind,
  type OrganizationSummary,
  organizationIdUsedBefore,
  recordAdminAction,
  recordOrganizationAction,
  renameOrganization,
  resetTwoFactor,
  revokeUserOAuthTokens,
  setOrganizationDomains,
  setOrganizationRequireSso,
  setOrganizationRequireTwoFactor,
  twoFactorRequiredDomains,
  type UserDetail,
  userStatus,
  verifiedDomainsOf,
} from "@repo/db";
import type { BetterAuthPlugin } from "better-auth";
import { createAuthEndpoint } from "better-auth/api";
import * as v from "valibot";
import type { ServerEnv } from "@/shared/config/env";
import {
  managementResource,
  ORGANIZATION_DIRECTORY_SCOPE,
  ORGANIZATION_SCOPES,
  ORGANIZATIONS_API_PATH,
} from "@/shared/config/management";
import {
  accountDisabledTemplate,
  accountEnabledTemplate,
  type EmailContent,
  twoFactorResetTemplate,
} from "@/shared/email";
import type { LocaleSettingsCache } from "@/shared/i18n/locale-settings";
import type { Locale } from "@/shared/i18n/locales";
import { accountLocale } from "@/shared/i18n/negotiate";
import {
  isEmailDomain,
  isPublicMailDomain,
  MAX_ORGANIZATION_DOMAINS,
} from "@/shared/validation/email-domains";
import { emitAccountAction } from "@/shared/webhooks/account-events";
import type { WebhookEvents } from "@/shared/webhooks/emitter";
import { SECURITY_PAGES } from "./account-pages";
import { AUTH_PAGES } from "./auth-pages";
import {
  type DirectoryApi,
  DirectoryTokenRace,
  directoryBaseUrl,
  directoryToken,
  issueDirectoryToken,
  revokeDirectoryToken,
} from "./directory-tokens";
import { managedUserView } from "./management-api";
import { organizationDomainRecord, verifyOrganizationDomains } from "./organization-domains";
import type { PlatformClient } from "./platform-client";
import { type EndpointContext, parse, refuse, serviceCaller } from "./service-api";
import { hashSetupSecret, newSetupSecret, SETUP_LINK_HOURS, setupLinkUrl } from "./setup-links";
import { endPolicySessions, endProviderSessions } from "./single-sign-on";
import type { TwoFactorDomains } from "./two-factor-domains";
import { twoFactorRequired } from "./two-factor-policy";

// The organization API (plan_multi_tenant.md): the platform's side of its customers'
// identity. On the management API's resource, for one client only (the platform, chosen on /admin/organizations), whatever
// scopes another is given. Organizations here are references to the platform's, under its ids:
// their names, the email domains each proves it owns, and the accounts at those domains, which
// the organization manages. Members and roles stay in the platform.
//
// Unlike the management API, account actions happen at once: the organization's own admin
// decided, in the platform, about an account the organization provably owns. Only managed
// accounts (an email at one of its verified domains, or below one) and never an admin's; a
// guest's account is out of reach. Every change is recorded with the organization, the client
// and the platform user who asked (X-Acting-User, recorded as given, trusted for nothing).

/** A year, as the admin pages allow. */
const LONGEST_DISABLE_SECONDS = 365 * 24 * 60 * 60;

/** Managed accounts one page of the list holds. */
export const ACCOUNTS_PER_PAGE = 50;

/** Directory groups one page of the list holds. */
export const GROUPS_PER_PAGE = 50;

function groupView(group: DirectoryGroup) {
  return {
    id: group.id,
    name: group.displayName,
    externalId: group.externalId,
    members: group.members,
    createdAt: group.createdAt.toISOString(),
    updatedAt: group.updatedAt.toISOString(),
  };
}

const IdSchema = v.pipe(v.string(), v.uuid("must be an id"));

const NameSchema = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(100));

const DomainsSchema = v.pipe(
  v.array(v.pipe(v.string(), v.trim(), v.toLowerCase())),
  v.transform((domains) => [...new Set(domains)]),
  v.maxLength(MAX_ORGANIZATION_DOMAINS, `must have at most ${MAX_ORGANIZATION_DOMAINS} domains`),
  v.check((domains) => domains.every(isEmailDomain), "must be domains like example.com"),
  v.check(
    (domains) => !domains.some(isPublicMailDomain),
    "must not be a free mail service: anyone can have an address there",
  ),
);

const CreateSchema = v.object({
  id: IdSchema,
  name: NameSchema,
  domains: v.optional(DomainsSchema, []),
});

/** What the organization decides for itself; a setting left out stays as it is. */
const SettingsSchema = v.object({
  requireSso: v.optional(v.boolean()),
  requireTwoFactor: v.optional(v.boolean()),
});

const AccountLookupSchema = v.union([
  v.object({ id: IdSchema }),
  v.object({ email: v.pipe(v.string(), v.trim(), v.email(), v.maxLength(320)) }),
]);

const AccountActionSchema = v.object({ userId: IdSchema });

const DisableSchema = v.object({
  userId: IdSchema,
  until: v.optional(v.pipe(v.string(), v.isoTimestamp("must be an ISO 8601 time"))),
  /** Why, for the admins: never shown to the person. */
  reason: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(500))),
});

const PageSchema = v.object({
  page: v.optional(
    v.pipe(v.string(), v.regex(/^[1-9][0-9]{0,5}$/, "must be a page number"), v.transform(Number)),
    "1",
  ),
});

/** An organization as the platform sees it, with the record each domain is proven by. */
export type OrganizationView = {
  id: string;
  name: string;
  /** Its managed accounts must sign in through its SSO, while it has an enabled provider. */
  requireSso: boolean;
  /** Its managed accounts must have two-factor on, unless they sign in through its SSO. */
  requireTwoFactor: boolean;
  domains: { domain: string; verified: boolean; record: { name: string; value: string } }[];
  createdAt: string;
};

/** Who the platform says asked: up to 200 printable characters, else nothing. */
function actingUserOf(ctx: EndpointContext): string | undefined {
  const raw = (ctx.request?.headers ?? ctx.headers)?.get("x-acting-user")?.trim();
  if (!raw || raw.length > 200) return undefined;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: refusing control characters.
  return /[\u0000-\u001f\u007f]/.test(raw) ? undefined : raw;
}

const emailMoment = (locale: Locale) =>
  new Intl.DateTimeFormat(locale === "en" ? "en-GB" : locale, {
    dateStyle: "long",
    timeStyle: "short",
    timeZone: "UTC",
  });

export type OrganizationApiDeps = {
  env: Pick<
    ServerEnv,
    "betterAuthUrl" | "betterAuthSecret" | "appName" | "emailLogoUrl" | "twoFactorRequiredForAdmins"
  >;
  database: Executor;
  /** createAuth's sendEmail: renders and sends after the response. */
  sendEmail: (to: string, email: Promise<EmailContent>) => void;
  /** Which client is the platform, as an admin chose it; none answers nobody. */
  platformClient: PlatformClient;
  /** Cleared after any change, so the two-factor policy sees it at once in this process. */
  twoFactorDomains: TwoFactorDomains;
  localeSettings: LocaleSettingsCache;
  webhooks: WebhookEvents;
  /** DNS, for checking domains; tests pass a stub. */
  resolveTxt?: ((name: string) => Promise<string[][]>) | undefined;
  /** With SCIM=true: the SCIM plugin's server calls, for the directory token endpoints. */
  directory?: (() => DirectoryApi) | undefined;
};

/** The organization API's endpoints. Only with ORGANIZATION_API=true; after oauthProvider. */
export function organizationApi(deps: OrganizationApiDeps): BetterAuthPlugin {
  const { env, database, sendEmail, platformClient, twoFactorDomains, localeSettings } = deps;
  const caller = serviceCaller(managementResource(env.betterAuthUrl));

  async function recordAccountAction(entry: NewAdminAction) {
    await recordAdminAction(database, entry);
    await emitAccountAction(deps.webhooks, entry);
  }

  /** The platform's client, with the scope, and who it says asked. */
  async function platform(ctx: EndpointContext, scope: string) {
    const { clientId, scopes } = await caller(ctx, scope);
    const platformClientId = await platformClient.get();
    if (platformClientId === null || clientId !== platformClientId) {
      throw refuse(
        "FORBIDDEN",
        "not_the_platform",
        "Only the platform's client may use the organization API.",
      );
    }
    return { clientId, scopes, actingUser: actingUserOf(ctx) };
  }

  /**
   * Whether the disable in force is this organization's: the latest one recorded, made by the
   * platform. A directory's disable is the directory's to lift, unless the directory has turned
   * the account on again and put back the timed disable it found: that one is whoever made it.
   */
  async function disabledBy(organizationId: string, user: UserDetail): Promise<boolean> {
    if (await directoryHasAccountOff(database, user.id)) return false;
    const latest = await latestAdminAction(database, user.id, "user.disable");
    if (!latest) return false;
    if (!latest.byDirectory) return latest.organizationId === organizationId;
    const putBack = latest.detail !== null && user.banExpires?.toISOString() === latest.detail;
    if (!putBack) return false;
    const before = await latestAdminAction(database, user.id, "user.disable", {
      exceptDirectory: true,
    });
    return before?.organizationId === organizationId;
  }

  /** One of the platform's organizations; any other is as good as none. */
  async function own(clientId: string, id: unknown): Promise<OrganizationSummary> {
    const organizationId = parse(IdSchema, id);
    const organization = await getOrganization(database, organizationId);
    if (!organization || organization.createdByClient !== clientId) {
      throw refuse("NOT_FOUND", "not_found", "There's no such organization.");
    }
    return organization;
  }

  function view(organization: OrganizationSummary): OrganizationView {
    return {
      id: organization.id,
      name: organization.name,
      requireSso: organization.requireSso,
      requireTwoFactor: organization.requireTwoFactor,
      domains: organization.domains.map(({ domain, verified }) => ({
        domain,
        verified,
        record: organizationDomainRecord(env.betterAuthSecret, organization.id, domain),
      })),
      createdAt: organization.createdAt.toISOString(),
    };
  }

  async function fresh(id: string): Promise<OrganizationView> {
    const organization = await getOrganization(database, id);
    if (!organization) throw refuse("NOT_FOUND", "not_found", "There's no such organization.");
    return view(organization);
  }

  function audit(
    organizationId: string,
    action: OrganizationActionKind,
    who: { clientId: string; actingUser: string | undefined },
    detail?: string,
  ) {
    twoFactorDomains.clear();
    return recordOrganizationAction(database, {
      organizationId,
      action,
      actor: { clientId: who.clientId },
      actingUser: who.actingUser,
      detail,
    });
  }

  /** An account the organization manages: at one of its verified domains, and not an admin's. */
  async function managedAccount(organizationId: string, userId: string): Promise<UserDetail> {
    const [domains, user] = await Promise.all([
      verifiedDomainsOf(database, organizationId),
      getUserDetail(database, userId),
    ]);
    // An account outside its domains is as good as none: the organization can't tell it exists.
    if (!user || !emailInSsoDomains(user.email, domains)) {
      throw refuse("NOT_FOUND", "not_found", "There's no such account in this organization.");
    }
    if (user.role === "admin") {
      throw refuse(
        "FORBIDDEN",
        "admin_account",
        "Admin accounts are managed on this server's admin pages.",
      );
    }
    return user;
  }

  async function languageOf(user: UserDetail): Promise<Locale> {
    return accountLocale(user.locale, await localeSettings.get());
  }

  function brand() {
    return { appName: env.appName, logoUrl: env.emailLogoUrl };
  }

  const json = { method: "POST" as const, metadata: { allowedMediaTypes: ["application/json"] } };
  const post = { method: "POST" as const };
  const base = ORGANIZATIONS_API_PATH;
  const directory = deps.directory;

  /** Directory sync: the base URL its IdP sends to, and the token in force (never the token). */
  const directoryEndpoints = directory
    ? {
        organizationDirectory: createAuthEndpoint(
          `${base}/:id/scim`,
          { method: "GET" },
          async (ctx) => {
            const who = await platform(ctx, ORGANIZATION_DIRECTORY_SCOPE);
            const organization = await own(who.clientId, ctx.params.id);
            const token = await directoryToken(directory(), organization.id);
            ctx.setHeader("Cache-Control", "no-store");
            return ctx.json({
              url: directoryBaseUrl(env.betterAuthUrl),
              token: token && {
                createdAt: token.createdAt.toISOString(),
                expiresAt: token.expiresAt.toISOString(),
                lastUsedAt: token.lastUsedAt?.toISOString() ?? null,
              },
            });
          },
        ),

        organizationDirectoryToken: createAuthEndpoint(
          `${base}/:id/scim/token`,
          post,
          async (ctx) => {
            const who = await platform(ctx, ORGANIZATION_DIRECTORY_SCOPE);
            const organization = await own(who.clientId, ctx.params.id);
            const issued = await issueDirectoryToken(
              directory(),
              organization.id,
              `client:${who.clientId}`,
            ).catch((error: unknown) => {
              if (!(error instanceof DirectoryTokenRace)) throw error;
              throw refuse(
                "CONFLICT",
                "token_race",
                "Another token was made at the same moment, and it's the one in force.",
              );
            });
            await audit(
              organization.id,
              issued.replaced ? "organization.scim_token_rotate" : "organization.scim_token_create",
              who,
            );
            ctx.setStatus(201);
            ctx.setHeader("Cache-Control", "no-store");
            return ctx.json({
              url: directoryBaseUrl(env.betterAuthUrl),
              token: issued.token,
              expiresAt: issued.expiresAt.toISOString(),
            });
          },
        ),

        organizationDirectoryTokenRevoke: createAuthEndpoint(
          `${base}/:id/scim/token/revoke`,
          post,
          async (ctx) => {
            const who = await platform(ctx, ORGANIZATION_DIRECTORY_SCOPE);
            const organization = await own(who.clientId, ctx.params.id);
            const revoked = await revokeDirectoryToken(
              directory(),
              organization.id,
              `client:${who.clientId}`,
            );
            if (revoked) await audit(organization.id, "organization.scim_token_revoke", who);
            return ctx.json({ revoked });
          },
        ),

        // The groups its directory pushed, for the platform to map to its own roles. Read only:
        // what a group means is the platform's to decide.
        organizationGroups: createAuthEndpoint(
          `${base}/:id/groups`,
          { method: "GET" },
          async (ctx) => {
            const who = await platform(ctx, ORGANIZATION_SCOPES.accounts);
            const organization = await own(who.clientId, ctx.params.id);
            const { page } = parse(PageSchema, ctx.query);
            const total = await countDirectoryGroups(database, organization.id);
            const groups = await listDirectoryGroups(database, organization.id, {
              limit: GROUPS_PER_PAGE,
              offset: (page - 1) * GROUPS_PER_PAGE,
            });
            ctx.setHeader("Cache-Control", "no-store");
            return ctx.json({
              groups: groups.map(groupView),
              page,
              pageCount: Math.max(1, Math.ceil(total / GROUPS_PER_PAGE)),
              total,
            });
          },
        ),

        organizationGroupMembers: createAuthEndpoint(
          `${base}/:id/groups/:groupId/members`,
          { method: "GET" },
          async (ctx) => {
            const who = await platform(ctx, ORGANIZATION_SCOPES.accounts);
            const organization = await own(who.clientId, ctx.params.id);
            const groupId = parse(IdSchema, ctx.params.groupId);
            const { page } = parse(PageSchema, ctx.query);
            const group = await getDirectoryGroup(database, organization.id, groupId);
            if (!group) throw refuse("NOT_FOUND", "not_found", "There's no such group.");
            // As the account list shows them: managed accounts only, never an admin's.
            const filter = {
              domains: await verifiedDomainsOf(database, organization.id),
              directoryGroup: { organizationId: organization.id, groupId },
            };
            const total = await countUsers(database, filter);
            const accounts = await listUsers(database, {
              ...filter,
              limit: ACCOUNTS_PER_PAGE,
              offset: (page - 1) * ACCOUNTS_PER_PAGE,
            });
            ctx.setHeader("Cache-Control", "no-store");
            return ctx.json({
              group: groupView(group),
              accounts: accounts.map((user) =>
                managedUserView({ ...user, banReason: null, locale: null }),
              ),
              page,
              pageCount: Math.max(1, Math.ceil(total / ACCOUNTS_PER_PAGE)),
              total,
            });
          },
        ),

        organizationAccountGroups: createAuthEndpoint(
          `${base}/:id/accounts/:userId/groups`,
          { method: "GET" },
          async (ctx) => {
            const who = await platform(ctx, ORGANIZATION_SCOPES.accounts);
            const organization = await own(who.clientId, ctx.params.id);
            const userId = parse(IdSchema, ctx.params.userId);
            await managedAccount(organization.id, userId);
            const groups = await listAccountDirectoryGroups(database, organization.id, userId);
            ctx.setHeader("Cache-Control", "no-store");
            return ctx.json({ groups: groups.map(groupView) });
          },
        ),
      }
    : {};

  return {
    id: "organization-api",
    endpoints: {
      ...directoryEndpoints,
      organizationCreate: createAuthEndpoint(base, json, async (ctx) => {
        const who = await platform(ctx, ORGANIZATION_SCOPES.manage);
        const input = parse(CreateSchema, ctx.body);
        if (
          (await getOrganization(database, input.id)) ||
          (await organizationIdUsedBefore(database, input.id))
        ) {
          throw refuse("CONFLICT", "exists", "An organization had this id. Use a new one.");
        }
        const made = await createOrganization(database, {
          id: input.id,
          name: input.name,
          createdByClient: who.clientId,
          domains: input.domains,
        });
        if (made.status !== "created") {
          throw refuse(
            "CONFLICT",
            "domain_taken",
            `Another organization claims ${made.domains.join(", ")}.`,
          );
        }
        await audit(made.id, "organization.create", who, input.domains.join(",") || undefined);
        ctx.setStatus(201);
        return ctx.json({ organization: await fresh(made.id) });
      }),

      organizationGet: createAuthEndpoint(`${base}/:id`, { method: "GET" }, async (ctx) => {
        const who = await platform(ctx, ORGANIZATION_SCOPES.manage);
        const organization = await own(who.clientId, ctx.params.id);
        ctx.setHeader("Cache-Control", "no-store");
        return ctx.json({ organization: view(organization) });
      }),

      organizationRename: createAuthEndpoint(`${base}/:id/rename`, json, async (ctx) => {
        const who = await platform(ctx, ORGANIZATION_SCOPES.manage);
        const organization = await own(who.clientId, ctx.params.id);
        const { name } = parse(v.object({ name: NameSchema }), ctx.body);
        await renameOrganization(database, organization.id, name);
        await audit(organization.id, "organization.rename", who);
        return ctx.json({ organization: await fresh(organization.id) });
      }),

      organizationDomains: createAuthEndpoint(`${base}/:id/domains`, json, async (ctx) => {
        const who = await platform(ctx, ORGANIZATION_SCOPES.manage);
        const organization = await own(who.clientId, ctx.params.id);
        const { domains } = parse(v.object({ domains: DomainsSchema }), ctx.body);
        const updated = await setOrganizationDomains(database, organization.id, domains);
        if (updated === "domain-taken") {
          throw refuse("CONFLICT", "domain_taken", "Another organization claims one of them.");
        }
        await audit(organization.id, "organization.domains", who, domains.join(",") || undefined);
        return ctx.json({ organization: await fresh(organization.id) });
      }),

      organizationSettings: createAuthEndpoint(`${base}/:id/settings`, json, async (ctx) => {
        const who = await platform(ctx, ORGANIZATION_SCOPES.manage);
        const organization = await own(who.clientId, ctx.params.id);
        const { requireSso, requireTwoFactor } = parse(SettingsSchema, ctx.body);
        if (requireSso !== undefined && requireSso !== organization.requireSso) {
          await setOrganizationRequireSso(database, organization.id, requireSso);
          await audit(organization.id, "organization.require_sso", who, requireSso ? "on" : "off");
        }
        if (requireTwoFactor !== undefined && requireTwoFactor !== organization.requireTwoFactor) {
          await setOrganizationRequireTwoFactor(database, organization.id, requireTwoFactor);
          await audit(
            organization.id,
            "organization.require_two_factor",
            who,
            requireTwoFactor ? "on" : "off",
          );
        }
        if (requireSso || requireTwoFactor)
          await endPolicySessions(ctx, database, organization.id, deps.webhooks);
        return ctx.json({ organization: await fresh(organization.id) });
      }),

      organizationEndSetupLinks: createAuthEndpoint(
        `${base}/:id/setup-link/end`,
        post,
        async (ctx) => {
          const who = await platform(ctx, ORGANIZATION_SCOPES.manage);
          const organization = await own(who.clientId, ctx.params.id);
          const ended = await endOrganizationSetupLinks(database, organization.id);
          await audit(organization.id, "organization.setup_links_end", who, String(ended));
          return ctx.json({ ended });
        },
      ),

      organizationSetupLink: createAuthEndpoint(`${base}/:id/setup-link`, post, async (ctx) => {
        const who = await platform(ctx, ORGANIZATION_SCOPES.manage);
        const organization = await own(who.clientId, ctx.params.id);
        const token = newSetupSecret("nsl");
        const expiresAt = new Date(Date.now() + SETUP_LINK_HOURS * 60 * 60 * 1000);
        await createSetupLink(database, {
          organizationId: organization.id,
          tokenHash: hashSetupSecret(token),
          expiresAt,
          createdByClient: who.clientId,
          actingUser: who.actingUser,
          directorySync:
            directory !== undefined && who.scopes.includes(ORGANIZATION_DIRECTORY_SCOPE),
        });
        await audit(organization.id, "organization.setup_link", who);
        ctx.setStatus(201);
        ctx.setHeader("Cache-Control", "no-store");
        return ctx.json({
          url: setupLinkUrl(env.betterAuthUrl, token),
          expiresAt: expiresAt.toISOString(),
        });
      }),

      organizationVerifyDomains: createAuthEndpoint(
        `${base}/:id/verify-domains`,
        post,
        async (ctx) => {
          const who = await platform(ctx, ORGANIZATION_SCOPES.manage);
          const organization = await own(who.clientId, ctx.params.id);
          const before = new Set(
            organization.domains.filter((d) => d.verified).map((d) => d.domain),
          );
          const checked = await verifyOrganizationDomains(
            {
              db: database,
              secret: env.betterAuthSecret,
              ...(deps.resolveTxt ? { resolveTxt: deps.resolveTxt } : {}),
            },
            organization.id,
          );
          const after = await fresh(organization.id);
          const newly = after.domains.filter((d) => d.verified && !before.has(d.domain));
          if (newly.length > 0) {
            await audit(
              organization.id,
              "organization.domains_verified",
              who,
              newly.map((d) => d.domain).join(","),
            );
            await endPolicySessions(ctx, database, organization.id, deps.webhooks);
          }
          return ctx.json({ organization: after, missing: checked?.missing ?? [] });
        },
      ),

      organizationDelete: createAuthEndpoint(`${base}/:id/delete`, post, async (ctx) => {
        const who = await platform(ctx, ORGANIZATION_SCOPES.manage);
        const organization = await own(who.clientId, ctx.params.id);
        // Its company sign-in goes first, with the accounts and sessions that came through it.
        for (const provider of organization.providers) {
          await endProviderSessions(ctx, database, provider.providerId, deps.webhooks);
          for (const userId of (await deleteSsoProvider(database, provider.providerId)) ?? []) {
            await revokeUserOAuthTokens(database, userId);
          }
        }
        await deleteOrganization(database, organization.id);
        await audit(organization.id, "organization.delete", who);
        return ctx.json({ deleted: true });
      }),

      organizationAccounts: createAuthEndpoint(
        `${base}/:id/accounts`,
        { method: "GET" },
        async (ctx) => {
          const who = await platform(ctx, ORGANIZATION_SCOPES.accounts);
          const organization = await own(who.clientId, ctx.params.id);
          const { page } = parse(PageSchema, ctx.query);
          const domains = await verifiedDomainsOf(database, organization.id);
          const total = await countUsers(database, { domains });
          const accounts = await listUsers(database, {
            domains,
            limit: ACCOUNTS_PER_PAGE,
            offset: (page - 1) * ACCOUNTS_PER_PAGE,
          });
          ctx.setHeader("Cache-Control", "no-store");
          return ctx.json({
            accounts: accounts.map((user) =>
              managedUserView({ ...user, banReason: null, locale: null }),
            ),
            page,
            pageCount: Math.max(1, Math.ceil(total / ACCOUNTS_PER_PAGE)),
            total,
          });
        },
      ),

      organizationAccountLookup: createAuthEndpoint(
        `${base}/:id/accounts/lookup`,
        { method: "GET" },
        async (ctx) => {
          const who = await platform(ctx, ORGANIZATION_SCOPES.accounts);
          const organization = await own(who.clientId, ctx.params.id);
          const query = parse(AccountLookupSchema, ctx.query);
          const domains = await verifiedDomainsOf(database, organization.id);
          const id =
            "id" in query ? query.id : (await getUserSecurityByEmail(database, query.email))?.id;
          const found = id ? await getUserDetail(database, id) : undefined;
          if (!found || found.role === "admin" || !emailInSsoDomains(found.email, domains)) {
            throw refuse("NOT_FOUND", "not_found", "There's no such account in this organization.");
          }
          ctx.setHeader("Cache-Control", "no-store");
          return ctx.json({ account: managedUserView(found) });
        },
      ),

      organizationAccountSignOut: createAuthEndpoint(
        `${base}/:id/accounts/sign-out`,
        json,
        async (ctx) => {
          const who = await platform(ctx, ORGANIZATION_SCOPES.accounts);
          const organization = await own(who.clientId, ctx.params.id);
          const { userId } = parse(AccountActionSchema, ctx.body);
          await managedAccount(organization.id, userId);
          // Through Better Auth, so each session's apps get their back-channel logout.
          await ctx.context.internalAdapter.deleteUserSessions(userId);
          await revokeUserOAuthTokens(database, userId);
          await recordAccountAction({
            action: "user.sign_out",
            targetUserId: userId,
            actor: { clientId: who.clientId },
            organizationId: organization.id,
            actingUser: who.actingUser,
          });
          return ctx.json({ account: await accountView(userId) });
        },
      ),

      organizationAccountDisable: createAuthEndpoint(
        `${base}/:id/accounts/disable`,
        json,
        async (ctx) => {
          const who = await platform(ctx, ORGANIZATION_SCOPES.accounts);
          const organization = await own(who.clientId, ctx.params.id);
          const input = parse(DisableSchema, ctx.body);
          const user = await managedAccount(organization.id, input.userId);
          // A disable someone else made stays as it is: this one would shorten or replace it.
          if (userStatus(user) === "disabled" && !(await disabledBy(organization.id, user))) {
            throw refuse(
              "CONFLICT",
              "disabled_elsewhere",
              "Someone else disabled the account, so this organization can't change that.",
            );
          }
          const until = input.until ? new Date(input.until) : undefined;
          if (until) {
            const seconds = (until.getTime() - Date.now()) / 1000;
            if (seconds <= 0 || seconds > LONGEST_DISABLE_SECONDS) {
              throw refuse("BAD_REQUEST", "invalid_request", "until must be within the next year.");
            }
          }
          await ctx.context.internalAdapter.updateUser(input.userId, {
            banned: true,
            banReason: input.reason || null,
            banExpires: until ?? null,
          });
          await ctx.context.internalAdapter.deleteUserSessions(input.userId);
          await revokeUserOAuthTokens(database, input.userId);
          await recordAccountAction({
            action: "user.disable",
            targetUserId: input.userId,
            actor: { clientId: who.clientId },
            detail: until?.toISOString(),
            organizationId: organization.id,
            actingUser: who.actingUser,
          });
          sendEmail(
            user.email,
            languageOf(user).then((locale) =>
              accountDisabledTemplate({
                ...brand(),
                locale,
                until: until ? `${emailMoment(locale).format(until)} UTC` : undefined,
              }),
            ),
          );
          return ctx.json({ account: await accountView(input.userId) });
        },
      ),

      organizationAccountEnable: createAuthEndpoint(
        `${base}/:id/accounts/enable`,
        json,
        async (ctx) => {
          const who = await platform(ctx, ORGANIZATION_SCOPES.accounts);
          const organization = await own(who.clientId, ctx.params.id);
          const { userId } = parse(AccountActionSchema, ctx.body);
          const user = await managedAccount(organization.id, userId);
          if (userStatus(user) !== "disabled") {
            throw refuse("CONFLICT", "not_disabled", "The account isn't disabled.");
          }
          // Only a disable this organization made: an admin's, or another service's, stays.
          if (!(await disabledBy(organization.id, user))) {
            throw refuse(
              "CONFLICT",
              "disabled_elsewhere",
              "This organization didn't disable the account, so it can't enable it.",
            );
          }
          await ctx.context.internalAdapter.updateUser(userId, {
            banned: false,
            banReason: null,
            banExpires: null,
          });
          await recordAccountAction({
            action: "user.enable",
            targetUserId: userId,
            actor: { clientId: who.clientId },
            organizationId: organization.id,
            actingUser: who.actingUser,
          });
          sendEmail(
            user.email,
            languageOf(user).then((locale) =>
              accountEnabledTemplate({
                ...brand(),
                locale,
                loginUrl: `${env.betterAuthUrl}${AUTH_PAGES.login}`,
              }),
            ),
          );
          return ctx.json({ account: await accountView(userId) });
        },
      ),

      organizationAccountResetTwoFactor: createAuthEndpoint(
        `${base}/:id/accounts/reset-two-factor`,
        json,
        async (ctx) => {
          const who = await platform(ctx, ORGANIZATION_SCOPES.accounts);
          const organization = await own(who.clientId, ctx.params.id);
          const { userId } = parse(AccountActionSchema, ctx.body);
          const user = await managedAccount(organization.id, userId);
          const passkeys = await countPasskeys(database, userId);
          if (user.twoFactorEnabled || passkeys > 0) {
            await resetTwoFactor(database, userId);
            await recordAccountAction({
              action: "user.two_factor.reset",
              targetUserId: userId,
              actor: { clientId: who.clientId },
              organizationId: organization.id,
              actingUser: who.actingUser,
            });
            const required = twoFactorRequired(user, {
              requiredForAdmins: env.twoFactorRequiredForAdmins,
              requiredDomains: await twoFactorRequiredDomains(database),
            });
            sendEmail(
              user.email,
              languageOf(user).then((locale) =>
                twoFactorResetTemplate({
                  ...brand(),
                  locale,
                  settingsUrl: `${env.betterAuthUrl}${SECURITY_PAGES.twoFactor}`,
                  required,
                  passkeysRemoved: passkeys > 0,
                }),
              ),
            );
          }
          // After the factors are gone, and every time: a lost device may hold a session that
          // proved two factors, and trying again after a failure finishes it.
          await ctx.context.internalAdapter.deleteUserSessions(userId);
          await revokeUserOAuthTokens(database, userId);
          return ctx.json({ account: await accountView(userId) });
        },
      ),
    },
  } satisfies BetterAuthPlugin;

  async function accountView(userId: string) {
    const user = await getUserDetail(database, userId);
    if (!user) throw refuse("NOT_FOUND", "not_found", "There's no such account.");
    return managedUserView(user);
  }
}
