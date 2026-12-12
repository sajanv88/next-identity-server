import { SSO_REFUSALS } from "@/shared/auth/single-sign-on";
import type { SsoProblem } from "../types";

// What the ?error= codes on the way back from a company's sign-in mean: a key of the
// dictionary's ssoSignIn.problems. Only these are explained; anything else, and the provider's
// own error_description, get the general words.

const PROBLEMS: Record<string, SsoProblem> = {
  [SSO_REFUSALS.disabled]: "disabled",
  [SSO_REFUSALS.notProvisioned]: "notProvisioned",
  account_not_linked: "notLinked",
  access_denied: "cancelled",
  BANNED_USER: "accountDisabled",
};

export function ssoProblem(code: string): SsoProblem {
  return Object.hasOwn(PROBLEMS, code) ? (PROBLEMS[code] ?? "general") : "general";
}
