import * as v from "valibot";
import type { FieldErrors } from "@/shared/validation/field-errors";
import { CurrentPasswordSchema, message, NewPasswordSchema } from "@/shared/validation/fields";

export const ChangePasswordSchema = v.object({
  currentPassword: CurrentPasswordSchema,
  newPassword: NewPasswordSchema,
  confirmPassword: v.pipe(v.string(), v.nonEmpty(message("confirmPasswordRequired"))),
});

export type ChangePasswordInput = v.InferOutput<typeof ChangePasswordSchema>;
export type ChangePasswordField = keyof ChangePasswordInput;
export const CHANGE_PASSWORD_FIELDS = [
  "currentPassword",
  "newPassword",
  "confirmPassword",
] as const satisfies ChangePasswordField[];

/** The checks across fields, once each is fine on its own. */
export function crossFieldErrors(input: ChangePasswordInput): FieldErrors<ChangePasswordField> {
  if (input.newPassword === input.currentPassword) {
    return { newPassword: message("passwordUnchanged") };
  }
  if (input.newPassword !== input.confirmPassword) {
    return { confirmPassword: message("passwordsDiffer") };
  }
  return {};
}

export const SessionIdSchema = v.pipe(v.string(), v.uuid());

/** Deleting your own account: your email address typed out, and your password. */
export const DeleteAccountSchema = v.object({
  confirmation: v.pipe(
    v.string(),
    v.trim(),
    v.toLowerCase(),
    v.nonEmpty(message("confirmEmailRequired")),
    v.maxLength(254, message("confirmEmailMismatch")),
  ),
  password: CurrentPasswordSchema,
});

export type DeleteAccountInput = v.InferOutput<typeof DeleteAccountSchema>;
export type DeleteAccountField = keyof DeleteAccountInput;
export const DELETE_ACCOUNT_FIELDS = [
  "confirmation",
  "password",
] as const satisfies DeleteAccountField[];
