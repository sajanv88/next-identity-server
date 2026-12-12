import "server-only";
import { authErrorKey, isCaptchaRefusal } from "@/shared/auth/auth-errors";
import { AUTH_PAGES } from "@/shared/auth/auth-pages";
import type { AuthCaller } from "@/shared/auth/endpoint";
import type { ErrorKey, ValidationKey } from "@/shared/i18n/messages";
import type { SignUpField, SignUpInput } from "../schemas/signup";

/** Better Auth's codes for problems with one field, and which field. */
const FIELD_CODES: Record<string, [SignUpField, ValidationKey]> = {
  PASSWORD_TOO_SHORT: ["password", "passwordTooShort"],
  PASSWORD_TOO_LONG: ["password", "passwordTooLong"],
  INVALID_EMAIL: ["email", "emailInvalid"],
};

export type SignUpOutcome =
  | { kind: "sent" }
  | { kind: "field"; field: SignUpField; message: ValidationKey }
  | { kind: "failed"; message: ErrorKey };

/** Where the emailed confirmation link lands, signed in, before going on to `next`. */
function confirmationUrl(next: string): string {
  return `${AUTH_PAGES.verifyEmail}?${new URLSearchParams({ next })}`;
}

/**
 * Creates the account and sends the confirmation link. "Sent" whatever the address: Better
 * Auth answers an existing address exactly like a new one (and emails its owner).
 */
export async function signUp(
  call: AuthCaller,
  input: SignUpInput,
  next: string,
): Promise<SignUpOutcome> {
  const result = await call({
    path: "/sign-up/email",
    body: { ...input, callbackURL: confirmationUrl(next) },
  });
  if (result.ok) return { kind: "sent" };
  const field = result.error.code ? FIELD_CODES[result.error.code] : undefined;
  if (field) return { kind: "field", field: field[0], message: field[1] };
  return { kind: "failed", message: authErrorKey(result.error, "signUpFailed") };
}

/**
 * Sends a new confirmation link. The same answer whether or not the address is waiting to be
 * confirmed; only the rate limit is said out loud.
 */
export async function resendVerification(
  call: AuthCaller,
  email: string,
  next: string,
): Promise<{ kind: "sent" } | { kind: "failed"; message: ErrorKey }> {
  const result = await call({
    path: "/send-verification-email",
    body: { email, callbackURL: confirmationUrl(next) },
  });
  // Only refusals that say nothing about the address get through: the rate limit, and the
  // captcha (checked before Better Auth looks the address up).
  if (!result.ok && (result.status === 429 || isCaptchaRefusal(result.error))) {
    return { kind: "failed", message: authErrorKey(result.error, "tryAgain") };
  }
  return { kind: "sent" };
}
