import type {
  AdminActionKind,
  ManagementRequestAction,
  ManagementRequestStatus,
  UserRole,
  UserStatus,
} from "@repo/db";
import type { SessionRow } from "@/shared/auth/devices";
import type { FieldErrors } from "@/shared/validation/field-errors";
import type { PageWindow } from "@/shared/validation/paging";
import type { DecideRequestField } from "./schemas/requests";
import type { DeleteUserField, DisableUserField } from "./schemas/users";

/** Two-factor as an admin sees it: on, off, or required and not set up yet. */
export type TwoFactorState = "on" | "off" | "pending";

/** A row of the user list. Dates are ISO 8601. */
export type UserRow = {
  id: string;
  name: string;
  email: string;
  image: string | null;
  role: UserRole;
  status: UserStatus;
  twoFactor: TwoFactorState;
  lastActiveAt: string | null;
  createdAt: string;
};

/** One page of the list, and the search it shows. */
export type UsersPage = PageWindow & {
  users: UserRow[];
  search: string;
  status: UserStatus | undefined;
};

/** An entry of a user's history: what an admin did, and who. */
export type HistoryEntry = {
  id: string;
  action: AdminActionKind;
  /** A role or an ISO date, depending on the action. */
  detail: string | null;
  /** The admin's name, or "A service", or "A former admin". */
  by: string;
  at: string;
  /** For an app's access removed: the app's name. */
  app?: string | undefined;
};

/** A user's admin page. */
export type UserProfile = UserRow & {
  /** When a disabled account opens again by itself (ISO 8601), or null. */
  disabledUntil: string | null;
  /** Why it was disabled, as the admin wrote it. */
  disabledReason: string | null;
  /** An admin requires two-factor of this person. */
  twoFactorRequired: boolean;
  /** Required because they're an admin and the server requires it of every admin. */
  twoFactorRequiredAsAdmin: boolean;
  activeSessions: number;
  passkeys: number;
  /** The admin looking at the page: they can't act on their own account here. */
  isSelf: boolean;
};

/** One page of the sessions on a user's admin page. */
export type UserSessionsPage = PageWindow & { sessions: SessionRow[] };

/** What stopped an admin action, for the screen to say. */
export type AdminProblem =
  /** The account is gone. */
  | "not-found"
  /** The admin's own account. */
  | "self"
  /** The admin session ended, or isn't an admin's any more. */
  | "not-allowed"
  | "failed";

export type AdminResult = { ok: true } | { ok: false; problem: AdminProblem };

export type DisableUserState = {
  attempt: number;
  values: { reason: string; period: string };
  errors?: FieldErrors<DisableUserField> | undefined;
  formError?: string | undefined;
  done?: boolean | undefined;
};

export type DeleteUserState = {
  attempt: number;
  errors?: FieldErrors<DeleteUserField> | undefined;
  formError?: string | undefined;
  done?: boolean | undefined;
};

/** What stopped an admin's decision on a service's request, for the screen to say. */
export type RequestProblem =
  | AdminProblem
  /** Another admin decided it, or it expired. */
  | "decided"
  /** The account is an admin's now: a service can't act on it. */
  | "admin-account"
  /** The service that asked is deleted or disabled. */
  | "service-gone"
  /** The disable was to end by now. */
  | "until-passed"
  /** An enable for an account that isn't disabled any more. */
  | "not-disabled"
  /** An enable for an account an admin disabled on the admin pages. */
  | "disabled-by-admin";

export type RequestResult = { ok: true } | { ok: false; problem: RequestProblem };

/** A row of the requests screen. Dates are ISO 8601. */
export type RequestRow = {
  id: string;
  action: ManagementRequestAction;
  status: ManagementRequestStatus;
  userId: string;
  userName: string;
  userEmail: string;
  /** The service's name, or what to call it when it has none or is gone. */
  service: string;
  serviceGone: boolean;
  /** For a disable: when the account opens again; null is until enabled. */
  until: string | null;
  /** Why, as the service wrote it. */
  reason: string | null;
  note: string | null;
  /** Why an approved request couldn't be done. */
  problem: RequestProblem | null;
  decidedBy: string | null;
  decidedAt: string | null;
  createdAt: string;
  expiresAt: string;
};

export type RequestView = "pending" | "decided";

/** One page of the requests screen. */
export type RequestsPage = PageWindow & {
  view: RequestView;
  requests: RequestRow[];
  /** How many are waiting, for the tab. */
  pendingCount: number;
};

export type DecideRequestState = {
  attempt: number;
  values: { note: string };
  errors?: FieldErrors<DecideRequestField> | undefined;
  formError?: string | undefined;
  done?: boolean | undefined;
};

/** One app's access to one account: a consent, or a refresh token that still works. */
export type GrantRow = {
  userId: string;
  name: string;
  email: string;
  clientId: string;
  /** The app's name, or its client id when it has none. */
  app: string;
  scopes: string[];
  apis: string[];
  /** ISO 8601. */
  grantedAt: string;
  /** When the app last got a token that's kept (a sign-in or a refresh), ISO 8601, or null. */
  lastUsedAt: string | null;
  /** Whether it can get tokens without the person (offline access). */
  offline: boolean;
};
