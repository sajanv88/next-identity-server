import "server-only";
import { authErrorKey, isDisabledAccount } from "@/shared/auth/auth-errors";
import { type AuthCaller, continuationUrl, type EndpointError } from "@/shared/auth/endpoint";
import type { ErrorKey } from "@/shared/i18n/messages";
import type { PasswordFailure, SecondFactorMethod, VerifyRefusal } from "../types";

// The two-factor endpoints, as the feature's server actions use them. Each one runs through
// Better Auth's handler (rate limited: 5 tries a minute) with the browser's cookies: the pending
// sign-in cookie for the sign-in step, the session for the settings.

const WRONG_CODE: Record<SecondFactorMethod, ErrorKey> = {
  totp: "totpMismatch",
  backup: "backupCodeMismatch",
};

export type VerifyOutcome =
  | { kind: "continue"; url: string }
  | { kind: "verified" }
  | { kind: "field"; message: ErrorKey }
  | { kind: "problem"; problem: VerifyRefusal };

function verifyProblem(error: EndpointError): VerifyRefusal {
  if (error.code === "INVALID_TWO_FACTOR_COOKIE") return { kind: "expired" };
  if (isDisabledAccount(error)) return { kind: "message", message: "accountDisabled" };
  if (error.code === "ACCOUNT_TEMPORARILY_LOCKED") {
    return { kind: "message", message: "twoFactorLocked" };
  }
  return { kind: "message", message: authErrorKey(error, "codeCheckFailed") };
}

/**
 * The second step of signing in. Inside an app's flow the signed query goes along, and Better
 * Auth answers with where it goes on (consent, or the app).
 */
export async function verifySecondFactor(
  call: AuthCaller,
  input: { method: SecondFactorMethod; code: string; trustDevice: boolean },
  oauthQuery: string,
): Promise<VerifyOutcome> {
  const result = await call({
    path: input.method === "totp" ? "/two-factor/verify-totp" : "/two-factor/verify-backup-code",
    body: { code: input.code, trustDevice: input.trustDevice },
    oauthQuery,
  });
  if (!result.ok) {
    if (result.error.code === "INVALID_CODE" || result.error.code === "INVALID_BACKUP_CODE") {
      return { kind: "field", message: WRONG_CODE[input.method] };
    }
    return { kind: "problem", problem: verifyProblem(result.error) };
  }
  const url = continuationUrl(result.data);
  return url ? { kind: "continue", url } : { kind: "verified" };
}

/** A settings change behind the password: a wrong password is the field's, the rest the form's. */
function passwordFailure(error: EndpointError, attempt: number): PasswordFailure {
  if (error.code === "INVALID_PASSWORD") return { attempt, error: "wrongPassword" };
  return { attempt, formError: authErrorKey(error, "tryAgain") };
}

export type SetupStarted =
  | { ok: true; totpURI: string; backupCodes: string[] }
  | { ok: false; failure: PasswordFailure };

/** Starts setup: a new secret and backup codes. Two-factor isn't on until a code confirms it. */
export async function startSetup(
  call: AuthCaller,
  password: string,
  attempt: number,
): Promise<SetupStarted> {
  const result = await call({ path: "/two-factor/enable", body: { password } });
  if (!result.ok) return { ok: false, failure: passwordFailure(result.error, attempt) };
  const { totpURI, backupCodes } = result.data;
  if (typeof totpURI !== "string" || !Array.isArray(backupCodes)) {
    return { ok: false, failure: { attempt, formError: "tryAgain" } };
  }
  return { ok: true, totpURI, backupCodes: backupCodes.map(String) };
}

/** Confirms the new authenticator with its current code: this turns two-factor on. */
export async function confirmSetup(
  call: AuthCaller,
  code: string,
): Promise<{ ok: true } | { ok: false; message: ErrorKey }> {
  const result = await call({ path: "/two-factor/verify-totp", body: { code } });
  if (result.ok) return { ok: true };
  return {
    ok: false,
    message:
      result.error.code === "INVALID_CODE"
        ? "setupCodeMismatch"
        : authErrorKey(result.error, "codeCheckFailed"),
  };
}

/** New backup codes; the old ones stop working at once. */
export async function regenerateBackupCodes(
  call: AuthCaller,
  password: string,
  attempt: number,
): Promise<{ ok: true; backupCodes: string[] } | { ok: false; failure: PasswordFailure }> {
  const result = await call({ path: "/two-factor/generate-backup-codes", body: { password } });
  if (!result.ok) return { ok: false, failure: passwordFailure(result.error, attempt) };
  const codes = result.data.backupCodes;
  return Array.isArray(codes)
    ? { ok: true, backupCodes: codes.map(String) }
    : { ok: false, failure: { attempt, formError: "tryAgain" } };
}

/** Turns two-factor off; the backup codes go with it. */
export async function disableTwoFactor(
  call: AuthCaller,
  password: string,
  attempt: number,
): Promise<{ ok: true } | { ok: false; failure: PasswordFailure }> {
  const result = await call({ path: "/two-factor/disable", body: { password } });
  return result.ok ? { ok: true } : { ok: false, failure: passwordFailure(result.error, attempt) };
}
