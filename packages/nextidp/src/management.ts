// `nextidp/management`: a service's side of Next-Identity Server's management API (an API of
// that server only, not of OpenID Connect). It looks accounts up at once, and asks for a
// sign-out, a disable or an enable, each of which waits for an admin's approval: the answer
// is a request to check back on, not something done. The service's own token (client
// credentials) is asked for per scope, kept, and renewed once if the API refuses it.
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
  | "invalid_request";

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
};

export type ManagementOptions = IdpOptions & {
  /**
   * The management API's address. Default: `<issuer>/api/auth/management`, where
   * Next-Identity Server serves it with MANAGEMENT_API=true.
   */
  url?: string | undefined;
};

type Scope = keyof typeof MANAGEMENT_SCOPES;

function iso(value: Date | string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new IdpError("misconfigured", "nextidp: a management date must be a valid date.");
  }
  return date.toISOString();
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
    scope: Scope,
    send: (http: Http, url: string, auth: Record<string, string>) => Promise<Answer>,
  ): Promise<Answer> {
    const { url, idp, http } = ready();
    const tokenFor = (fresh: boolean) =>
      idp.serviceToken({ scopes: [MANAGEMENT_SCOPES[scope]], resource: url, fresh });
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
    const answer = await call("manage", (http, url, auth) =>
      http.postJson(`${url}${path}`, body, auth),
    );
    if (!answer.ok) throw refusalOf(answer);
    return (answer.data as { request: ManagedRequest }).request;
  }

  return {
    async findUser(by) {
      const query = new URLSearchParams("email" in by ? { email: by.email } : { id: by.id });
      const answer = await call("read", (http, url, auth) =>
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
      const answer = await call("manage", (http, url, auth) =>
        http.get(`${url}/requests/${encodeURIComponent(id)}`, auth),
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
      const answer = await call("manage", (http, url, auth) =>
        http.get(`${url}/requests${text ? `?${text}` : ""}`, auth),
      );
      if (!answer.ok) throw refusalOf(answer);
      return answer.data as ManagedRequestPage;
    },
  };
}
