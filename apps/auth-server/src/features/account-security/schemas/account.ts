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
