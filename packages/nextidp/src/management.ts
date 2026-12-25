// `nextidp/management`: a service's side of Next-Identity Server's management API (an API of
// that server only, not of OpenID Connect). It looks accounts up at once, and asks for a
// sign-out, a disable or an enable, each of which waits for an admin's approval: the answer
// is a request to check back on, not something done. Its `organizations` group is the
// organization API, for the platform's own client: organizations, their domains, and the
// accounts they manage, which act at once, their directory sync tokens and the groups their
// directories pushed. The service's own token (client credentials) is
// asked for per scope, kept, and renewed once if the API refuses it.
import { type IdpOptions, resolveServiceConfig } from "./config.js";
import { IdpError, isIdpError } from "./errors.js";
import { type Answer, createIdpHttp, type Http } from "./http.js";
import { createIdp, type Idp } from "./idp.js";
import { withoutTrailingSlashes } from "./slashes.js";

/** The scopes the management API checks: looking up, and asking for changes. */
export const MANAGEMENT_SCOPES = {
  read: "management:users.read",
  manage: "management:users.manage",
} as const;

/**
 * The organization API's scopes (ORGANIZATION_API=true), for the client an admin chose as the
 * platform: changing organizations and their domains, acting on their managed accounts (and
 * reading their directory groups), and their directory sync tokens (with SCIM=true there).
 */
export const ORGANIZATION_SCOPES = {
  manage: "organizations:manage",
  accounts: "organizations:accounts",
  directory: "organizations:directory",
} as const;

/** Where the API is on the auth server, after its issuer. */
const MANAGEMENT_PATH = "/api/auth/management";

export type ManagedUserStatus = "active" | "disabled" | "unconfirmed";

/** An account as the management API shows it: no secrets, no reason an admin wrote. */
export type ManagedUser = {
  id: string;
  email: string;
  name: string;
  emailVerified: boolean;
  status: ManagedUserStatus;
  /** When a disabled account opens again; null when it's until enabled, or not disabled. */
  disabledUntil: string | null;
  twoFactorEnabled: boolean;
  createdAt: string;
  /** When one of its sessions was last used; null when none is left. */
  lastActiveAt: string | null;
};

export type ManagedRequestAction = "user.sign_out" | "user.disable" | "user.enable";

/**
 * Where a request stands. `pending` until an admin decides; `approved` is done; `denied`
 * comes with the admin's `note`, if any; `expired` after 7 days without a decision; `failed`
 * when it was approved but something had changed (`problem` says what).
 */
export type ManagedRequestStatus = "pending" | "approved" | "denied" | "expired" | "failed";

/** A request this service filed, as the API shows it. Dates are ISO 8601. */
export type ManagedRequest = {
  id: string;
  action: ManagedRequestAction;
  userId: string;
  status: ManagedRequestStatus;
  /** For a disable: when the account opens again; null is until enabled. */
  until: string | null;
  /** What the deciding admin wrote, if anything. */
  note: string | null;
  /** Why an approved request couldn't be done, when it failed. */
  problem: string | null;
  createdAt: string;
  expiresAt: string;
  decidedAt: string | null;
};

/** One page of this service's requests, newest first. */
export type ManagedRequestPage = {
  requests: ManagedRequest[];
  page: number;
  pageCount: number;
  total: number;
};

export type RequestFilter = {
  status?: ManagedRequestStatus | undefined;
  /** Only requests about this account. */
  userId?: string | undefined;
  /** Only requests decided or expired since then: what changed since the last check. */
  since?: Date | string | undefined;
  /** From 1; 50 requests a page. */
  page?: number | undefined;
};

export type DisableOptions = {
  /** When the account opens again by itself (within a year); none: until it's enabled. */
  until?: Date | string | undefined;
  /** Why, for the admins who decide. The person never sees it. */
  reason?: string | undefined;
};

/** One of an organization's email domains, and the DNS record that proves it. */
export type OrganizationDomain = {
  domain: string;
  verified: boolean;
  /** The TXT record to publish: `name` is the host, `value` the text. */
  record: { name: string; value: string };
};

/** An organization as the organization API shows it, under the platform's own id. */
export type Organization = {
  id: string;
  name: string;
  domains: OrganizationDomain[];
  /** Its managed accounts must sign in through its company sign-in, once that's on. */
  requireSso: boolean;
  /** Its managed accounts must have two-factor, unless they sign in through its company sign-in. */
  requireTwoFactor: boolean;
  createdAt: string;
};

/** What `settings` changes; anything left out stays. */
export type OrganizationSettings = {
  requireSso?: boolean | undefined;
  requireTwoFactor?: boolean | undefined;
};

/** A single-use link for the organization's own admin to set up its company sign-in. */
export type SetupLink = { url: string; expiresAt: string };

export type NewOrganization = {
  /** The platform's own id for it, a UUID: the auth server keeps it as the organization's id. */
  id: string;
  name: string;
  /** Email domains it claims, each to be proven with its DNS record. At most ten, no free mail. */
  domains?: string[] | undefined;
};

/** What checking an organization's DNS records found. */
export type DomainCheck = {
  organization: Organization;
  /** The domains whose record wasn't there (yet). */
  missing: string[];
};

/** One page of the accounts an organization manages, by email, 50 a page. */
export type OrganizationAccountPage = {
  accounts: ManagedUser[];
  page: number;
  pageCount: number;
  total: number;
};

/** An organization's directory sync: where its identity provider sends, and the token in force. */
export type DirectorySync = {
  /** The SCIM base URL to give the identity provider (Okta, Entra ID). */
  url: string;
  /** The token in force, never the token itself; null when there's none. */
  token: { createdAt: string; expiresAt: string; lastUsedAt: string | null } | null;
};

/** A new directory sync token, shown once: give it to the identity provider. */
export type DirectoryToken = { url: string; token: string; expiresAt: string };

/** A group an organization's directory pushed over SCIM, to map to the platform's own roles. */
export type DirectoryGroup = {
  id: string;
  name: string;
  /** The identity provider's own id for it, when it sent one. */
  externalId: string | null;
  /** How many members the directory pushed; the members listed are the managed ones only. */
  members: number;
  createdAt: string;
  updatedAt: string;
};

/** One page of an organization's directory groups, by name, 50 a page. */
export type DirectoryGroupPage = {
  groups: DirectoryGroup[];
  page: number;
  pageCount: number;
  total: number;
};

/** A directory group and one page of its members, as the account list shows accounts. */
export type DirectoryGroupMembers = {
  group: DirectoryGroup;
  accounts: ManagedUser[];
  page: number;
  pageCount: number;
  total: number;
};

/**
 * Who in the platform asked, sent as X-Acting-User and recorded beside the change; the auth
 * server trusts it for nothing else. Up to 200 characters, no line breaks.
 */
export type ActingAs = { actingUser?: string | undefined };

/**
 * `directorySync` asks for the link with the directory scope too, so the organization's admin
 * can make its directory sync token on the setup page.
 */
export type SetupLinkOptions = ActingAs & { directorySync?: boolean | undefined };

/**
 * What the management API refused, by the code it answered with. `request()` and
 * `findUser()` answer undefined for a not_found rather than throwing.
 */
export type ManagementRefusal =
  /** The token was refused (401): a client that's disabled, or not linked to the API. */
  | "invalid_token"
  /** The client lacks the scope the call needs (403). */
  | "insufficient_scope"
  /** An admin's account: only another admin manages it, on the admin pages (403). */
  | "admin_account"
  /** There's no such account (404). */
  | "not_found"
  /** An enable for an account that isn't disabled (409). */
  | "not_disabled"
  /** An enable for an account an admin disabled on the admin pages (409). */
  | "disabled_by_admin"
  /** This service already has 100 requests waiting (429). */
  | "too_many_pending"
  /** Something in the call was wrong (400): `message` says what. */
  | "invalid_request"
  /** The organization API, from a client that isn't the platform's, or with none chosen (403). */
  | "not_the_platform"
  /** An organization with this id exists already (409). */
  | "exists"
  /** Another organization claims one of these domains (409). */
  | "domain_taken"
  /** An enable for an account this organization didn't disable (409). */
  | "disabled_elsewhere";

/** A refusal from the management API. Check it with `isManagementError`. */
export class ManagementError extends IdpError {
  /** The code the API answered with: a ManagementRefusal, or another the server sent. */
  readonly refusal: ManagementRefusal | (string & {});

  constructor(refusal: string, message: string, status: number) {
    super("management_refused", message, { status });
    this.refusal = refusal;
  }
}

export function isManagementError(error: unknown): error is ManagementError {
  return (
    isIdpError(error) &&
    error.code === "management_refused" &&
    typeof (error as { refusal?: unknown }).refusal === "string"
  );
}

/**
 * The organization API, for the platform's own client (`ORGANIZATION_SCOPES`). Another
 * client, or any client before an admin chooses the platform on the auth server's
 * Organizations screen, is refused with `not_the_platform`. An organization the platform
 * didn't create reads as none. Account calls act at once, and only on accounts the
 * organization manages: an email at one of its verified domains, or below one, and never an
 * admin's; any other account reads as none.
 */
export type Organizations = {
  /** Creates one under the platform's id. Needs the manage scope. */
  create(organization: NewOrganization, options?: ActingAs): Promise<Organization>;
  /** One of the platform's organizations; undefined when there's none. */
  get(id: string): Promise<Organization | undefined>;
  rename(id: string, name: string, options?: ActingAs): Promise<Organization>;
  /** Replaces its domains; the verified ones it keeps stay verified. */
  setDomains(id: string, domains: string[], options?: ActingAs): Promise<Organization>;
  /** Looks for each domain's DNS record now. */
  verifyDomains(id: string, options?: ActingAs): Promise<DomainCheck>;
  settings(id: string, settings: OrganizationSettings, options?: ActingAs): Promise<Organization>;
  /**
   * A new link, valid for 24 hours. Send it to the organization's admin only. With
   * `directorySync`, the setup page also offers directory sync (needs the directory scope).
   */
  setupLink(id: string, options?: SetupLinkOptions): Promise<SetupLink>;
  /** Ends every setup link it was given and the setup sessions they started: how many were live. */
  endSetupLinks(id: string, options?: ActingAs): Promise<number>;
  /**
   * Deletes it, with its company sign-in (and the accounts that came only through it).
   * False when there was none.
   */
  delete(id: string, options?: ActingAs): Promise<boolean>;
  /** The accounts it manages, 50 a page. Needs the accounts scope. */
  accounts(id: string, options?: { page?: number | undefined }): Promise<OrganizationAccountPage>;
  /** One account it manages, by email or id; undefined when it manages none such. */
  findAccount(id: string, by: { email: string } | { id: string }): Promise<ManagedUser | undefined>;
  /** Signs the account out everywhere, at once, and revokes its apps' tokens. */
  signOut(id: string, userId: string, options?: ActingAs): Promise<ManagedUser>;
  /** Disables the account at once, until a date (within a year) or until enabled. */
  disable(id: string, userId: string, options?: DisableOptions & ActingAs): Promise<ManagedUser>;
  /** Enables an account this organization disabled (`disabled_elsewhere` for any other). */
  enable(id: string, userId: string, options?: ActingAs): Promise<ManagedUser>;
  /** Turns the account's two-factor off, so it sets it up again. */
  resetTwoFactor(id: string, userId: string, options?: ActingAs): Promise<ManagedUser>;
  /**
   * Its directory sync: the SCIM URL and the token in force. Needs the directory scope.
   * Undefined when there's no such organization, or directory sync is off on the auth server.
   */
  directory(id: string): Promise<DirectorySync | undefined>;
  /** Makes its directory sync token, or replaces it: the one before stops at once. */
  directoryToken(id: string, options?: ActingAs): Promise<DirectoryToken>;
  /** Revokes its directory sync token; false when there was none. */
  revokeDirectoryToken(id: string, options?: ActingAs): Promise<boolean>;
  /** The groups its directory pushed, by name, 50 a page. Needs the accounts scope. */
  groups(id: string, options?: { page?: number | undefined }): Promise<DirectoryGroupPage>;
  /** A group and its managed members, 50 a page; undefined when it has no such group. */
  groupMembers(
    id: string,
    groupId: string,
    options?: { page?: number | undefined },
  ): Promise<DirectoryGroupMembers | undefined>;
  /** The groups an account it manages is in; undefined when it manages no such account. */
  accountGroups(id: string, userId: string): Promise<DirectoryGroup[] | undefined>;
};

export type Management = {
  /** An account by email or id, at once; undefined when there's none. Needs the read scope. */
  findUser(by: { email: string } | { id: string }): Promise<ManagedUser | undefined>;
  /** Asks for the account to be signed out everywhere. Waits for an admin: not done yet. */
  signOut(userId: string): Promise<ManagedRequest>;
  /** Asks for the account to be disabled, until a date or until enabled. Waits for an admin. */
  disable(userId: string, options?: DisableOptions): Promise<ManagedRequest>;
  /**
   * Asks for a disabled account to be enabled. Waits for an admin. Refused for an account an
   * admin disabled on the admin pages (`disabled_by_admin`), and one that isn't disabled.
   */
  enable(userId: string): Promise<ManagedRequest>;
  /** One of this service's requests, as it stands now; undefined when there's none. */
  request(id: string): Promise<ManagedRequest | undefined>;
  /** This service's requests, newest first, 50 a page. */
  requests(filter?: RequestFilter): Promise<ManagedRequestPage>;
  /** The organization API, for the platform's own client. */
  organizations: Organizations;
};

export type ManagementOptions = IdpOptions & {
  /**
   * The management API's address. Default: `<issuer>/api/auth/management`, where
   * Next-Identity Server serves it with MANAGEMENT_API=true.
   */
  url?: string | undefined;
};

type Scope =
  | (typeof MANAGEMENT_SCOPES)[keyof typeof MANAGEMENT_SCOPES]
  | (typeof ORGANIZATION_SCOPES)[keyof typeof ORGANIZATION_SCOPES];

function iso(value: Date | string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new IdpError("misconfigured", "nextidp: a management date must be a valid date.");
  }
  return date.toISOString();
}

/** The X-Acting-User header, when there's someone to name. */
function actingHeader(options: ActingAs | undefined): Record<string, string> {
  const actingUser = options?.actingUser?.trim();
  if (!actingUser) return {};
  // biome-ignore lint/suspicious/noControlCharactersInRegex: refusing control characters.
  if (actingUser.length > 200 || /[\u0000-\u001f\u007f]/.test(actingUser)) {
    throw new IdpError(
      "misconfigured",
      "nextidp: actingUser must be at most 200 characters, without line breaks.",
    );
  }
  return { "x-acting-user": actingUser };
}

/**
 * An id as one path segment. `.` and `..` survive encodeURIComponent and would move the call to
 * another path, so they're refused, as is an empty id.
 */
function segment(id: string): string {
  if (id === "" || id === "." || id === "..") {
    throw new IdpError("misconfigured", 'nextidp: an id must not be empty, "." or "..".');
  }
  return encodeURIComponent(id);
}

function refusalOf(answer: Answer): ManagementError {
  const data = (answer.data ?? {}) as { error?: unknown; error_description?: unknown };
  const code = typeof data.error === "string" ? data.error : `http_${answer.status}`;
  const description =
    typeof data.error_description === "string" ? data.error_description : "No description.";
  return new ManagementError(
    code,
    `The management API refused the call (${code}): ${description}`,
    answer.status,
  );
}

/**
 * A client for Next-Identity Server's management API, for a service with its own client:
 * `clientId` and `clientSecret` (IDP_CLIENT_ID, IDP_CLIENT_SECRET) and the issuer
 * (IDP_ISSUER), given the API and its scopes on the auth server's admin screen. Server code
 * only: it holds the client secret.
 *
 * ```ts
 * const accounts = management();
 * const user = await accounts.findUser({ email: "ada@example.com" });
 * const { id } = await accounts.disable(user.id, { reason: "Chargeback" }); // pending
 * const later = await accounts.request(id); // approved, denied, expired, failed or pending
 * ```
 */
export function management(
  options: ManagementOptions | (() => ManagementOptions) = {},
): Management {
  let resolved: { url: string; idp: Idp; http: Http } | undefined;

  const ready = () => {
    if (resolved) return resolved;
    const settings = typeof options === "function" ? options() : options;
    const config = resolveServiceConfig(settings);
    const url = withoutTrailingSlashes(settings.url ?? `${config.issuer}${MANAGEMENT_PATH}`);
    if (!URL.canParse(url) || !/^https?:/i.test(url)) {
      throw new IdpError("misconfigured", "nextidp is misconfigured: url must be an http(s) URL.");
    }
    resolved = { url, idp: createIdp(settings), http: createIdpHttp() };
    return resolved;
  };

  /** A call with the service's token for `scope`; a refused token is renewed once. */
  async function call(
    scope: Scope | readonly Scope[],
    send: (http: Http, url: string, auth: Record<string, string>) => Promise<Answer>,
  ): Promise<Answer> {
    const { url, idp, http } = ready();
    const scopes = typeof scope === "string" ? [scope] : [...scope];
    const tokenFor = (fresh: boolean) => idp.serviceToken({ scopes, resource: url, fresh });
    const sent = async (token: string) => {
      try {
        return await send(http, url, { authorization: `Bearer ${token}` });
      } catch {
        // http.ts's errors hold the message only; this one names no URL or token either.
        throw new IdpError("management_unavailable", "The management API didn't answer.");
      }
    };
    const token = await tokenFor(false);
    const answer = await sent(token);
    if (answer.status !== 401) return answer;
    idp.dropServiceToken(token);
    return sent(await tokenFor(true));
  }

  async function ask(path: string, body: Record<string, unknown>): Promise<ManagedRequest> {
    const answer = await call(MANAGEMENT_SCOPES.manage, (http, url, auth) =>
      http.postJson(`${url}${path}`, body, auth),
    );
    if (!answer.ok) throw refusalOf(answer);
    return (answer.data as { request: ManagedRequest }).request;
  }

  /** An organization's address under the API, with what follows it. */
  const at = (id: string, rest = "") => `/organizations/${segment(id)}${rest}`;

  /** A change through the organization API: the answer's data, or what it refused. */
  async function change<T>(
    scope: Scope | readonly Scope[],
    path: string,
    body: Record<string, unknown>,
    options: ActingAs | undefined,
  ): Promise<T> {
    const acting = actingHeader(options);
    const answer = await call(scope, (http, url, auth) =>
      http.postJson(`${url}${path}`, body, { ...auth, ...acting }),
    );
    if (!answer.ok) throw refusalOf(answer);
    return answer.data as T;
  }

  /** A read through the organization API; undefined for a not_found. */
  async function read<T>(scope: Scope, path: string): Promise<T | undefined> {
    const answer = await call(scope, (http, url, auth) => http.get(`${url}${path}`, auth));
    if (answer.status === 404) return undefined;
    if (!answer.ok) throw refusalOf(answer);
    return answer.data as T;
  }

  const account = async (
    id: string,
    action: string,
    body: Record<string, unknown>,
    options?: ActingAs,
  ) =>
    change<{ account: ManagedUser }>(
      ORGANIZATION_SCOPES.accounts,
      at(id, `/accounts/${action}`),
      body,
      options,
    ).then((data) => data.account);

  const organizations: Organizations = {
    async create(organization, options) {
      const body = {
        id: organization.id,
        name: organization.name,
        ...(organization.domains ? { domains: organization.domains } : {}),
      };
      const data = await change<{ organization: Organization }>(
        ORGANIZATION_SCOPES.manage,
        "/organizations",
        body,
        options,
      );
      return data.organization;
    },

    async get(id) {
      const data = await read<{ organization: Organization }>(ORGANIZATION_SCOPES.manage, at(id));
      return data?.organization;
    },

    async rename(id, name, options) {
      const data = await change<{ organization: Organization }>(
        ORGANIZATION_SCOPES.manage,
        at(id, "/rename"),
        { name },
        options,
      );
      return data.organization;
    },

    async setDomains(id, domains, options) {
      const data = await change<{ organization: Organization }>(
        ORGANIZATION_SCOPES.manage,
        at(id, "/domains"),
        { domains },
        options,
      );
      return data.organization;
    },

    verifyDomains: async (id, options) =>
      change<DomainCheck>(ORGANIZATION_SCOPES.manage, at(id, "/verify-domains"), {}, options),

    async settings(id, settings, options) {
      const data = await change<{ organization: Organization }>(
        ORGANIZATION_SCOPES.manage,
        at(id, "/settings"),
        {
          ...(settings.requireSso === undefined ? {} : { requireSso: settings.requireSso }),
          ...(settings.requireTwoFactor === undefined
            ? {}
            : { requireTwoFactor: settings.requireTwoFactor }),
        },
        options,
      );
      return data.organization;
    },

    setupLink: async (id, options) =>
      change<SetupLink>(
        options?.directorySync
          ? [ORGANIZATION_SCOPES.manage, ORGANIZATION_SCOPES.directory]
          : ORGANIZATION_SCOPES.manage,
        at(id, "/setup-link"),
        {},
        options,
      ),

    endSetupLinks: async (id, options) =>
      (
        await change<{ ended: number }>(
          ORGANIZATION_SCOPES.manage,
          at(id, "/setup-link/end"),
          {},
          options,
        )
      ).ended,

    async delete(id, options) {
      try {
        await change(ORGANIZATION_SCOPES.manage, at(id, "/delete"), {}, options);
        return true;
      } catch (error) {
        if (isManagementError(error) && error.refusal === "not_found") return false;
        throw error;
      }
    },

    async accounts(id, options = {}) {
      const query = options.page === undefined ? "" : `?page=${options.page}`;
      const page = await read<OrganizationAccountPage>(
        ORGANIZATION_SCOPES.accounts,
        at(id, `/accounts${query}`),
      );
      if (!page) {
        throw new ManagementError("not_found", "There's no such organization.", 404);
      }
      return page;
    },

    async findAccount(id, by) {
      const query = new URLSearchParams("email" in by ? { email: by.email } : { id: by.id });
      const data = await read<{ account: ManagedUser }>(
        ORGANIZATION_SCOPES.accounts,
        at(id, `/accounts/lookup?${query}`),
      );
      return data?.account;
    },

    signOut: (id, userId, options) => account(id, "sign-out", { userId }, options),

    async disable(id, userId, options = {}) {
      const until = iso(options.until);
      return account(
        id,
        "disable",
        {
          userId,
          ...(until ? { until } : {}),
          ...(options.reason ? { reason: options.reason } : {}),
        },
        options,
      );
    },

    enable: (id, userId, options) => account(id, "enable", { userId }, options),

    resetTwoFactor: (id, userId, options) => account(id, "reset-two-factor", { userId }, options),

    directory: async (id) => read<DirectorySync>(ORGANIZATION_SCOPES.directory, at(id, "/scim")),

    directoryToken: async (id, options) =>
      change<DirectoryToken>(ORGANIZATION_SCOPES.directory, at(id, "/scim/token"), {}, options),

    revokeDirectoryToken: async (id, options) =>
      (
        await change<{ revoked: boolean }>(
          ORGANIZATION_SCOPES.directory,
          at(id, "/scim/token/revoke"),
          {},
          options,
        )
      ).revoked,

    async groups(id, options = {}) {
      const query = options.page === undefined ? "" : `?page=${options.page}`;
      const page = await read<DirectoryGroupPage>(
        ORGANIZATION_SCOPES.accounts,
        at(id, `/groups${query}`),
      );
      if (!page) throw new ManagementError("not_found", "There's no such organization.", 404);
      return page;
    },

    async groupMembers(id, groupId, options = {}) {
      const query = options.page === undefined ? "" : `?page=${options.page}`;
      return read<DirectoryGroupMembers>(
        ORGANIZATION_SCOPES.accounts,
        at(id, `/groups/${segment(groupId)}/members${query}`),
      );
    },

    async accountGroups(id, userId) {
      const data = await read<{ groups: DirectoryGroup[] }>(
        ORGANIZATION_SCOPES.accounts,
        at(id, `/accounts/${segment(userId)}/groups`),
      );
      return data?.groups;
    },
  };

  return {
    async findUser(by) {
      const query = new URLSearchParams("email" in by ? { email: by.email } : { id: by.id });
      const answer = await call(MANAGEMENT_SCOPES.read, (http, url, auth) =>
        http.get(`${url}/users?${query}`, auth),
      );
      if (answer.status === 404) return undefined;
      if (!answer.ok) throw refusalOf(answer);
      return (answer.data as { user: ManagedUser }).user;
    },

    signOut: (userId) => ask("/users/sign-out", { userId }),

    async disable(userId, options = {}) {
      const until = iso(options.until);
      return ask("/users/disable", {
        userId,
        ...(until ? { until } : {}),
        ...(options.reason ? { reason: options.reason } : {}),
      });
    },

    enable: (userId) => ask("/users/enable", { userId }),

    async request(id) {
      const path = `/requests/${segment(id)}`;
      const answer = await call(MANAGEMENT_SCOPES.manage, (http, url, auth) =>
        http.get(`${url}${path}`, auth),
      );
      if (answer.status === 404) return undefined;
      if (!answer.ok) throw refusalOf(answer);
      return (answer.data as { request: ManagedRequest }).request;
    },

    async requests(filter = {}) {
      const query = new URLSearchParams();
      if (filter.status) query.set("status", filter.status);
      if (filter.userId) query.set("userId", filter.userId);
      const since = iso(filter.since);
      if (since) query.set("since", since);
      if (filter.page !== undefined) query.set("page", String(filter.page));
      const text = query.toString();
      const answer = await call(MANAGEMENT_SCOPES.manage, (http, url, auth) =>
        http.get(`${url}/requests${text ? `?${text}` : ""}`, auth),
      );
      if (!answer.ok) throw refusalOf(answer);
      return answer.data as ManagedRequestPage;
    },

    organizations,
  };
}
