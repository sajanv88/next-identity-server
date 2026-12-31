import "server-only";
import { db, organizationManagingEmail } from "@repo/db";
import { ADMIN_CANNOT_DELETE_SELF, MANAGED_ACCOUNT } from "@/shared/auth/account-policy";
import { authErrorKey } from "@/shared/auth/auth-errors";
import type { AuthCaller } from "@/shared/auth/endpoint";
import type { ErrorKey } from "@/shared/i18n/messages";
import type { DeleteAccountField, DeleteAccountInput } from "../schemas/account";
import type { AccountDeletion } from "../types";

export type DeleteAccountOutcome =
  | { kind: "deleted" }
  /** What was typed isn't the account's email address. */
  | { kind: "mismatch" }
  | { kind: "field"; field: DeleteAccountField; message: ErrorKey }
  | { kind: "failed"; message: ErrorKey };

/**
 * Deletes the signed-in person's account through Better Auth's /delete-user, with their
 * password (rate limited: 5 tries in 5 minutes). account-policy.ts refuses an admin and an
 * account an organization manages; createAuth's afterDelete records it and emails them.
 */
export async function deleteOwnAccount(
  call: AuthCaller,
  email: string,
  input: DeleteAccountInput,
): Promise<DeleteAccountOutcome> {
  if (input.confirmation !== email.toLowerCase()) return { kind: "mismatch" };
  const result = await call({ path: "/delete-user", body: { password: input.password } });
  if (result.ok) return { kind: "deleted" };
  switch (result.error.code) {
    case "INVALID_PASSWORD":
      return { kind: "field", field: "password", message: "wrongPassword" };
    case MANAGED_ACCOUNT:
      return { kind: "failed", message: "accountManaged" };
    case ADMIN_CANNOT_DELETE_SELF:
      return { kind: "failed", message: "adminCannotDeleteSelf" };
    default:
      return { kind: "failed", message: authErrorKey(result.error, "accountNotDeleted") };
  }
}

/**
 * Whether My profile offers deleting the account: never to an admin (another admin deletes
 * theirs), not for an account an organization manages, and only with a password to confirm.
 */
export async function accountDeletionFor(
  user: { email: string; role?: string | null | undefined },
  hasPassword: boolean,
): Promise<AccountDeletion | undefined> {
  if (user.role === "admin") return undefined;
  const organization = await organizationManagingEmail(db, user.email);
  if (organization) return { kind: "managed", organization: organization.name };
  return hasPassword ? { kind: "offered" } : { kind: "needs-password" };
}
