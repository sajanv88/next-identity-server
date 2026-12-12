import "server-only";
import { authErrorKey } from "@/shared/auth/auth-errors";
import type { AuthCaller } from "@/shared/auth/endpoint";
import type { ErrorKey } from "@/shared/i18n/messages";
import type { ChangePasswordField, ChangePasswordInput } from "../schemas/account";

export type ChangePasswordOutcome =
  | { kind: "changed" }
  | { kind: "field"; field: ChangePasswordField; message: ErrorKey }
  | { kind: "failed"; message: ErrorKey };

/**
 * Changes the password through Better Auth (rate limited: 5 tries in 5 minutes). Every other
 * session is signed out; this one gets a new session cookie.
 */
export async function changePassword(
  call: AuthCaller,
  input: ChangePasswordInput,
): Promise<ChangePasswordOutcome> {
  const result = await call({
    path: "/change-password",
    body: {
      currentPassword: input.currentPassword,
      newPassword: input.newPassword,
      revokeOtherSessions: true,
    },
  });
  if (result.ok) return { kind: "changed" };
  if (result.error.code === "INVALID_PASSWORD") {
    return { kind: "field", field: "currentPassword", message: "wrongCurrentPassword" };
  }
  if (result.error.code === "PASSWORD_TOO_SHORT" || result.error.code === "PASSWORD_TOO_LONG") {
    return { kind: "field", field: "newPassword", message: "passwordLength" };
  }
  return { kind: "failed", message: authErrorKey(result.error, "passwordNotChanged") };
}
