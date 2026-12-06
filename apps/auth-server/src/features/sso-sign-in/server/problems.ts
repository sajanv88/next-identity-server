import { DISABLED_ACCOUNT_TEXT } from "@/shared/auth/auth-errors";
import { SSO_REFUSALS } from "@/shared/auth/single-sign-on";
import type { SsoProblem } from "../types";

// What the ?error= codes on the way back from a company's sign-in mean. Only these are
// explained; anything else, and the provider's own error_description, get the general words.

const PROBLEMS: Record<string, SsoProblem> = {
  [SSO_REFUSALS.disabled]: {
    text: "Signing in through your company isn't available right now. Ask your administrator.",
  },
  [SSO_REFUSALS.notProvisioned]: {
    title: "You don't have an account here yet",
    text: "Your company signs you in, but only people it added can. Ask your administrator.",
  },
  account_not_linked: {
    title: "You already have an account",
    text: "An account with this email exists, and we couldn't confirm it's the one your company signs in. Sign in with your password instead.",
  },
  access_denied: { text: "Sign-in was cancelled." },
  BANNED_USER: { title: "This account is disabled", text: DISABLED_ACCOUNT_TEXT },
};

const GENERAL: SsoProblem = {
  text: "We couldn't sign you in through your company. Try again, or ask your administrator.",
};

export function ssoProblem(code: string): SsoProblem {
  return Object.hasOwn(PROBLEMS, code) ? (PROBLEMS[code] ?? GENERAL) : GENERAL;
}
