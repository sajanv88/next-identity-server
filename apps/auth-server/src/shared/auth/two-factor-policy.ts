import { emailInSsoDomains } from "@repo/db";

// Who must have two-factor on: anyone an admin requires it of, every admin when
// TWO_FACTOR_REQUIRED_FOR_ADMINS is on, and the managed accounts of an organization that
// requires it. Read from the session's user and the policy, so it needs no query of its own.

/** The fields of Better Auth's user this reads; unknown, as the plugins type them loosely. */
export type TwoFactorSubject = {
  email?: unknown;
  role?: unknown;
  twoFactorEnabled?: unknown;
  twoFactorRequired?: unknown;
};

export type TwoFactorPolicy = {
  requiredForAdmins: boolean;
  /** The verified domains of the organizations that require it of their managed accounts. */
  requiredDomains: readonly string[];
};

/** Whether this person must have two-factor on. `user` is Better Auth's user, any shape. */
export function twoFactorRequired(user: object, policy: TwoFactorPolicy): boolean {
  const subject = user as TwoFactorSubject;
  if (subject.twoFactorRequired === true) return true;
  if (subject.role === "admin") return policy.requiredForAdmins;
  return (
    typeof subject.email === "string" && emailInSsoDomains(subject.email, policy.requiredDomains)
  );
}

/**
 * Whether they must and haven't yet: they're sent to set it up before anything else. Not in a
 * session that came through a company identity provider, which owns the second factor, nor in
 * one that proved two factors itself (a passkey).
 */
export function mustSetUpTwoFactor(
  user: object,
  policy: TwoFactorPolicy,
  session?: object,
): boolean {
  const evidence = session as { ssoProviderId?: unknown; authMethods?: unknown } | undefined;
  if (typeof evidence?.ssoProviderId === "string") return false;
  if (
    typeof evidence?.authMethods === "string" &&
    evidence.authMethods.split(" ").includes("mfa")
  ) {
    return false;
  }
  return twoFactorRequired(user, policy) && (user as TwoFactorSubject).twoFactorEnabled !== true;
}
