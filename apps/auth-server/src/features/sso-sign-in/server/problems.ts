import { SSO_REFUSALS } from "@/shared/auth/single-sign-on";
import type { SsoProblem } from "../types";

// Only these codes are explained. Anything else, and the provider's own error_description,
// get the general words.

const PROBLEMS: Record<string, SsoProblem> = {
  [SSO_REFUSALS.disabled]: "disabled",
  [SSO_REFUSALS.notProvisioned]: "notProvisioned",
  [SSO_REFUSALS.outsideDomain]: "outsideDomain",
  [SSO_REFUSALS.adminAccount]: "adminAccount",
  [SSO_REFUSALS.notFresh]: "notFresh",
  account_not_linked: "notLinked",
  access_denied: "cancelled",
  BANNED_USER: "accountDisabled",
};

export function ssoProblem(code: string): SsoProblem {
  return Object.hasOwn(PROBLEMS, code) ? (PROBLEMS[code] ?? "general") : "general";
}
