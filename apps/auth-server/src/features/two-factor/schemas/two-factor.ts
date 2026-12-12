import * as v from "valibot";
import { CurrentPasswordSchema, message } from "@/shared/validation/fields";

/** A code from an authenticator app: six digits, changing every 30 seconds. */
export const TotpCodeSchema = v.pipe(
  v.string(),
  v.trim(),
  v.nonEmpty(message("totpRequired")),
  v.regex(/^\d{6}$/, message("totpDigits")),
);

/** One of the ten backup codes: xxxxx-xxxxx, letters and digits, case-sensitive. */
export const BackupCodeSchema = v.pipe(
  v.string(),
  v.trim(),
  v.nonEmpty(message("backupCodeRequired")),
  v.regex(/^[A-Za-z0-9]{5}-[A-Za-z0-9]{5}$/, message("backupCodeFormat")),
);

const TrustDeviceSchema = v.optional(
  v.pipe(
    v.literal("on"),
    v.transform(() => true),
  ),
  undefined,
);

export const VerifyTotpSchema = v.object({ code: TotpCodeSchema, trustDevice: TrustDeviceSchema });

export const VerifyBackupCodeSchema = v.object({
  code: BackupCodeSchema,
  trustDevice: TrustDeviceSchema,
});

/** Settings changes ask for the password first. */
export const PasswordConfirmSchema = v.object({ password: CurrentPasswordSchema });

/** Confirming a new authenticator during setup. */
export const ConfirmTotpSchema = v.object({ code: TotpCodeSchema });

/** Which form of the sign-in step was used: a hidden field, so checked like any other. */
export const SecondFactorMethodSchema = v.picklist(["totp", "backup"]);
