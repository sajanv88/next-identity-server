import "server-only";
import { authErrorKey } from "@/shared/auth/auth-errors";
import { AUTH_PAGES } from "@/shared/auth/auth-pages";
import type { AuthCaller } from "@/shared/auth/endpoint";
import type { ErrorKey } from "@/shared/i18n/messages";

/**
 * Asks for a reset link, which lands on /reset-password with ?token= added, keeping `next`.
 * The same answer whether or not the address has an account; only failures are said.
 */
export async function requestReset(
  call: AuthCaller,
  email: string,
  next: string,
): Promise<{ kind: "sent" } | { kind: "failed"; message: ErrorKey }> {
  const result = await call({
    path: "/request-password-reset",
    body: { email, redirectTo: `${AUTH_PAGES.resetPassword}?${new URLSearchParams({ next })}` },
  });
  if (result.ok) return { kind: "sent" };
  return { kind: "failed", message: authErrorKey(result.error, "linkNotSent") };
}

export type ResetOutcome =
  | { kind: "done" }
  /** The token was refused: expired, or already used. */
  | { kind: "expired" }
  | { kind: "password"; message: ErrorKey }
  | { kind: "failed"; message: ErrorKey };

/** Sets the new password with the emailed token: once, and it signs out every session. */
export async function resetPassword(
  call: AuthCaller,
  token: string,
  newPassword: string,
): Promise<ResetOutcome> {
  const result = await call({ path: "/reset-password", body: { token, newPassword } });
  if (result.ok) return { kind: "done" };
  if (result.error.code === "INVALID_TOKEN") return { kind: "expired" };
  if (result.error.code === "PASSWORD_TOO_SHORT" || result.error.code === "PASSWORD_TOO_LONG") {
    return { kind: "password", message: "passwordLength" };
  }
  return { kind: "failed", message: authErrorKey(result.error, "passwordNotChanged") };
}
