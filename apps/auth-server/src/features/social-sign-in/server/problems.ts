import { SSO_REQUIRED } from "@/shared/auth/auth-errors";
import { TWO_FACTOR_REQUIRED_ERROR } from "@/shared/auth/social-two-factor-guard";
import type { SocialProblem } from "../types";

// What Better Auth's ?error= codes mean for the person who comes back with one: a key of the
// dictionary's socialSignIn.problems. Only these codes are explained; anything else, and the
// provider's own error_description (written for developers, and by someone else), get the
// general words.

const PROBLEMS: Record<string, SocialProblem> = {
  [TWO_FACTOR_REQUIRED_ERROR]: "twoFactor",
  email_not_verified: "unverified",
  account_not_linked: "notLinked",
  unable_to_link_account: "notLinked",
  email_not_found: "noEmail",
  access_denied: "cancelled",
  // The admin plugin refused the session: the account is disabled.
  BANNED_USER: "disabled",
  [SSO_REQUIRED]: "ssoRequired",
};

export function socialProblem(code: string): SocialProblem {
  return Object.hasOwn(PROBLEMS, code) ? (PROBLEMS[code] ?? "general") : "general";
}
