import "server-only";
import {
  type AdminActor,
  countPasskeys,
  type Executor,
  getOAuthClient,
  getUserDetail,
  type NewAdminAction,
  recordActivity,
  recordAdminAction,
  removeUserGrant,
  resetTwoFactor,
  setTwoFactorRequired,
  twoFactorRequiredDomains,
  type UserDetail,
  userStatus,
} from "@repo/db";
import { SECURITY_PAGES } from "@/shared/auth/account-pages";
import { AUTH_PAGES } from "@/shared/auth/auth-pages";
import type { AuthCaller, EndpointError } from "@/shared/auth/endpoint";
import { twoFactorRequired } from "@/shared/auth/two-factor-policy";
import type { ServerEnv } from "@/shared/config/env";
import {
  accountDeletedTemplate,
  accountDisabledTemplate,
  accountEnabledTemplate,
  appAccessRemovedTemplate,
  type EmailContent,
  twoFactorResetTemplate,
} from "@/shared/email";
import type { Locale, LocaleSettings } from "@/shared/i18n/locales";
import { accountLocale } from "@/shared/i18n/negotiate";
import { emitAccountAction } from "@/shared/webhooks/account-events";
import type { WebhookEvents } from "@/shared/webhooks/emitter";
import type { Person } from "@/shared/webhooks/events";
import {
  type ChangeRoleInput,
  type DeleteUserInput,
  DISABLE_PERIODS,
  type DisableUserInput,
  type RemoveGrantInput,
  type RequireTwoFactorInput,
} from "../schemas/users";
import type { AdminProblem, AdminResult } from "../types";

// What an admin does to someone's account. Each function finds the account again, refuses the
// admin's own, runs Better Auth's admin endpoint where there is one (it checks the admin role
// again), records the action, and emails the person where they should hear of it. They take
// what they need as arguments, so the server actions and the tests pass the same things.

export type AdminDeps = {
  /** Better Auth's endpoints, with the admin's own session (callAuth, or a test browser's). */
  call: AuthCaller;
  db: Executor;
  /** The admin acting, as the audit log records them. */
  actor: { userId: string };
  sendEmail: (to: string, email: Promise<EmailContent>) => void;
  env: Pick<
    ServerEnv,
    "appName" | "emailLogoUrl" | "betterAuthUrl" | "twoFactorRequiredForAdmins" | "locales"
  >;
  /** The Languages screen's settings; the deployment's by default. */
  localeSettings?: (() => Promise<LocaleSettings>) | undefined;
  webhooks: WebhookEvents;
};

const NOT_FOUND = { ok: false, problem: "not-found" } as const;
const SELF = { ok: false, problem: "self" } as const;
export const OK = { ok: true } as const;

export function untilText(until: Date, locale: Locale): string {
  const when = new Intl.DateTimeFormat(locale === "en" ? "en-GB" : locale, {
    dateStyle: "long",
    timeStyle: "short",
    timeZone: "UTC",
  });
  return `${when.format(until)} UTC`;
}

export async function languageOf(deps: AdminDeps, saved: string | null | undefined) {
  return accountLocale(saved, deps.localeSettings ? await deps.localeSettings() : deps.env.locales);
}

export function brand(env: AdminDeps["env"]) {
  return { appName: env.appName, logoUrl: env.emailLogoUrl };
}

/** The account, unless it's gone or it's the admin's own. */
async function target(
  deps: AdminDeps,
  userId: string,
): Promise<{ ok: true; user: UserDetail } | { ok: false; problem: AdminProblem }> {
  if (userId === deps.actor.userId) return SELF;
  const user = await getUserDetail(deps.db, userId);
  return user ? { ok: true, user } : NOT_FOUND;
}

/** Better Auth's refusal, as something the screen can say. */
function problemFrom(error: EndpointError): AdminProblem {
  if (error.status === 404) return "not-found";
  if (error.status === 401 || error.status === 403) return "not-allowed";
  if (error.code?.startsWith("YOU_CANNOT_")) return "self";
  return "failed";
}

/** Runs an admin endpoint; a refusal is logged with its status and code only. */
export async function run(
  deps: AdminDeps,
  path: `/${string}`,
  body: Record<string, unknown>,
): Promise<AdminResult> {
  const result = await deps.call({ path, body });
  if (result.ok) return OK;
  const problem = problemFrom(result.error);
  const line = `user-admin: ${path} refused as ${problem} (status ${result.error.status}, ${String(result.error.code ?? result.error.error)})`;
  if (problem === "failed") console.error(line);
  else console.warn(line);
  return { ok: false, problem };
}

/** Records what was done to the account, and tells the webhooks that want to know. */
export async function recordAccountAction(
  deps: AdminDeps,
  entry: NewAdminAction,
  person?: Person,
): Promise<void> {
  await recordAdminAction(deps.db, entry);
  await emitAccountAction(deps.webhooks, entry, person);
}

function record(deps: AdminDeps, entry: Omit<NewAdminAction, "actor">, person?: Person) {
  const actor: AdminActor = { userId: deps.actor.userId };
  return recordAccountAction(deps, { ...entry, actor }, person);
}

/**
 * Disables an account, for a while or until an admin enables it: it can't sign in by any
 * method, its sessions end, and its apps' tokens are revoked (account-policy.ts).
 */
export async function disableUser(deps: AdminDeps, input: DisableUserInput): Promise<AdminResult> {
  const found = await target(deps, input.userId);
  if (!found.ok) return found;
  const seconds = DISABLE_PERIODS[input.period];
  const result = await run(deps, "/admin/ban-user", {
    userId: input.userId,
    ...(input.reason ? { banReason: input.reason } : {}),
    ...(seconds ? { banExpiresIn: seconds } : {}),
  });
  if (!result.ok) return result;

  const until = seconds ? new Date(Date.now() + seconds * 1000) : undefined;
  await record(deps, {
    action: "user.disable",
    targetUserId: input.userId,
    detail: until?.toISOString(),
  });
  deps.sendEmail(
    found.user.email,
    languageOf(deps, found.user.locale).then((locale) =>
      accountDisabledTemplate({
        ...brand(deps.env),
        locale,
        until: until ? untilText(until, locale) : undefined,
      }),
    ),
  );
  return OK;
}

/** Enables a disabled account. It's told only if it was disabled. */
export async function enableUser(deps: AdminDeps, userId: string): Promise<AdminResult> {
  const found = await target(deps, userId);
  if (!found.ok) return found;
  const wasDisabled = userStatus(found.user) === "disabled";
  const result = await run(deps, "/admin/unban-user", { userId });
  if (!result.ok) return result;
  await record(deps, { action: "user.enable", targetUserId: userId });
  if (wasDisabled) {
    deps.sendEmail(
      found.user.email,
      languageOf(deps, found.user.locale).then((locale) =>
        accountEnabledTemplate({
          ...brand(deps.env),
          locale,
          loginUrl: `${deps.env.betterAuthUrl}${AUTH_PAGES.login}`,
        }),
      ),
    );
  }
  return OK;
}

/** Ends every session of the account, and revokes its apps' tokens (account-policy.ts). */
export async function signOutUser(deps: AdminDeps, userId: string): Promise<AdminResult> {
  const found = await target(deps, userId);
  if (!found.ok) return found;
  const result = await run(deps, "/admin/revoke-user-sessions", { userId });
  if (!result.ok) return result;
  await record(deps, { action: "user.sign_out", targetUserId: userId });
  return OK;
}

/**
 * Takes one app's access to someone's account away: its consent goes, so it asks them again,
 * and the tokens it holds for them that are stored stop working. Tokens it was given for an API
 * aren't stored, so they last until they expire. An admin may do this for their own account.
 */
export async function removeGrant(deps: AdminDeps, input: RemoveGrantInput): Promise<AdminResult> {
  const user = await getUserDetail(deps.db, input.userId);
  if (!user) return NOT_FOUND;
  const client = await getOAuthClient(deps.db, input.clientId);
  if (!(await removeUserGrant(deps.db, input.userId, input.clientId))) return NOT_FOUND;
  await record(deps, {
    action: "user.grant_remove",
    targetUserId: input.userId,
    detail: input.clientId,
  });
  await recordActivity(deps.db, [
    { type: "grant_removed", userId: input.userId, clientId: input.clientId, outcome: "ok" },
  ]);
  deps.sendEmail(
    user.email,
    languageOf(deps, user.locale).then((locale) =>
      appAccessRemovedTemplate({
        ...brand(deps.env),
        locale,
        app: client?.name ?? input.clientId,
      }),
    ),
  );
  return OK;
}

/** Makes someone an admin, or a user again. */
export async function changeRole(deps: AdminDeps, input: ChangeRoleInput): Promise<AdminResult> {
  const found = await target(deps, input.userId);
  if (!found.ok) return found;
  if (found.user.role === input.role) return OK;
  const result = await run(deps, "/admin/set-role", { userId: input.userId, role: input.role });
  if (!result.ok) return result;
  await record(deps, { action: "user.role", targetUserId: input.userId, detail: input.role });
  return OK;
}

/**
 * Requires two-factor of someone, or stops requiring it. From their next request they're sent
 * to set it up, and no app signs them in until they have (two-factor-policy.ts).
 */
export async function requireTwoFactor(
  deps: AdminDeps,
  input: RequireTwoFactorInput,
): Promise<AdminResult> {
  const found = await target(deps, input.userId);
  if (!found.ok) return found;
  if (found.user.twoFactorRequired === input.required) return OK;
  if (!(await setTwoFactorRequired(deps.db, input.userId, input.required))) return NOT_FOUND;
  await record(deps, {
    action: input.required ? "user.two_factor.require" : "user.two_factor.unrequire",
    targetUserId: input.userId,
  });
  return OK;
}

/**
 * Turns two-factor off and removes the passkeys of someone who lost their devices, signs them
 * out everywhere (a lost device may hold a session that proved two factors), and tells them:
 * if they didn't ask, it's how they find out. If it's required of them, they set it up again
 * at their next sign-in.
 */
export async function resetUserTwoFactor(deps: AdminDeps, userId: string): Promise<AdminResult> {
  const found = await target(deps, userId);
  if (!found.ok) return found;
  const passkeys = await countPasskeys(deps.db, userId);
  if (found.user.twoFactorEnabled || passkeys > 0) {
    if (!(await resetTwoFactor(deps.db, userId))) return NOT_FOUND;
    await record(deps, { action: "user.two_factor.reset", targetUserId: userId });
    const required = twoFactorRequired(found.user, {
      requiredForAdmins: deps.env.twoFactorRequiredForAdmins,
      requiredDomains: await twoFactorRequiredDomains(deps.db),
    });
    deps.sendEmail(
      found.user.email,
      languageOf(deps, found.user.locale).then((locale) =>
        twoFactorResetTemplate({
          ...brand(deps.env),
          locale,
          settingsUrl: `${deps.env.betterAuthUrl}${SECURITY_PAGES.twoFactor}`,
          required,
          passkeysRemoved: passkeys > 0,
        }),
      ),
    );
  }
  // After the factors are gone, and every time: no session proved with them survives, and
  // trying again after a failed sign-out finishes it.
  const signedOut = await run(deps, "/admin/revoke-user-sessions", { userId });
  return signedOut.ok ? OK : signedOut;
}

export type DeleteResult = AdminResult | { ok: false; problem: "mismatch" };

/**
 * Deletes an account for good, once the admin has typed its email address. Its sessions,
 * sign-in methods, two-factor, consents and apps' tokens go with it (the tables cascade); the
 * audit log keeps the bare id.
 */
export async function deleteUser(deps: AdminDeps, input: DeleteUserInput): Promise<DeleteResult> {
  const found = await target(deps, input.userId);
  if (!found.ok) return found;
  if (input.confirmation !== found.user.email.toLowerCase()) {
    return { ok: false, problem: "mismatch" };
  }
  const result = await run(deps, "/admin/remove-user", { userId: input.userId });
  if (!result.ok) return result;
  const { email, emailVerified, name, role } = found.user;
  await record(
    deps,
    { action: "user.delete", targetUserId: input.userId },
    { email, emailVerified, name, role: role ?? undefined },
  );
  deps.sendEmail(
    found.user.email,
    languageOf(deps, found.user.locale).then((locale) =>
      accountDeletedTemplate({ ...brand(deps.env), locale }),
    ),
  );
  return OK;
}
