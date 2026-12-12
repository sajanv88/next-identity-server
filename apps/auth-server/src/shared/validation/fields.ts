import * as v from "valibot";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/shared/auth/constants";
import type { ValidationKey } from "@/shared/i18n/messages";

export const message = (key: ValidationKey): ValidationKey => key;

// Better Auth checks the same rules again. Messages are dictionary keys the actions translate.

export const EmailSchema = v.pipe(
  v.string(),
  v.trim(),
  v.toLowerCase(),
  v.nonEmpty(message("emailRequired")),
  v.maxLength(254, message("emailTooLong")),
  v.email(message("emailInvalid")),
);

/** A password being chosen: the same length rules Better Auth enforces. */
export const NewPasswordSchema = v.pipe(
  v.string(),
  v.minLength(PASSWORD_MIN_LENGTH, message("passwordTooShort")),
  v.maxLength(PASSWORD_MAX_LENGTH, message("passwordTooLong")),
);

/** A password being typed to sign in: only that there is one. */
export const CurrentPasswordSchema = v.pipe(v.string(), v.nonEmpty(message("passwordRequired")));

export const NameSchema = v.pipe(
  v.string(),
  v.trim(),
  v.nonEmpty(message("nameRequired")),
  v.maxLength(100, message("nameTooLong")),
);
