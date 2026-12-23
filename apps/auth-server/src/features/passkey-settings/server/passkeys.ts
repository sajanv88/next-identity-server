import "server-only";
import { getAuthenticatorName } from "@better-auth/passkey";
import { db, listPasskeys, type PasskeySummary } from "@repo/db";
import type { PublicKeyCredentialCreationOptionsJSON } from "@simplewebauthn/browser";
import { authErrorKey } from "@/shared/auth/auth-errors";
import type { AuthCaller, EndpointError } from "@/shared/auth/endpoint";
import type { ErrorKey } from "@/shared/i18n/messages";
import type { PasskeyRegistration } from "../schemas/passkeys";
import type { PasskeyRow } from "../types";

export function toPasskeyRow(passkey: PasskeySummary): PasskeyRow {
  return {
    id: passkey.id,
    label: passkey.name || (passkey.aaguid ? getAuthenticatorName(passkey.aaguid) : "") || "",
    synced: passkey.backedUp,
    createdAt: passkey.createdAt.toISOString(),
  };
}

export type StartOutcome =
  | { ok: true; options: PublicKeyCredentialCreationOptionsJSON }
  | { ok: false; field?: ErrorKey; form?: ErrorKey };

function startProblem(error: EndpointError): { field?: ErrorKey; form?: ErrorKey } {
  if (error.code === "INVALID_PASSWORD") return { field: "wrongPassword" };
  if (error.code === "PASSKEY_LIMIT_REACHED") return { form: "passkeyLimit" };
  return { form: authErrorKey(error, "tryAgain") };
}

/** The password grants this session one passkey; then a challenge for the browser to sign. */
export async function startAddingPasskey(
  call: AuthCaller,
  password: string,
): Promise<StartOutcome> {
  const allowed = await call({ path: "/passkey/allow-enrollment", body: { password } });
  if (!allowed.ok) return { ok: false, ...startProblem(allowed.error) };
  const options = await call({ path: "/passkey/generate-register-options", method: "GET" });
  if (!options.ok || typeof options.data.challenge !== "string") {
    return { ok: false, form: options.ok ? "tryAgain" : authErrorKey(options.error, "tryAgain") };
  }
  return { ok: true, options: options.data as unknown as PublicKeyCredentialCreationOptionsJSON };
}

export async function finishAddingPasskey(
  call: AuthCaller,
  response: PasskeyRegistration,
  name: string,
): Promise<{ ok: true } | { ok: false; message: ErrorKey }> {
  const result = await call({
    path: "/passkey/verify-registration",
    body: { response, ...(name ? { name } : {}) },
  });
  if (result.ok) return { ok: true };
  if (result.error.code === "PASSKEY_ENROLLMENT_NOT_ALLOWED") {
    return { ok: false, message: "passkeyStartAgain" };
  }
  return { ok: false, message: authErrorKey(result.error, "passkeyNotAdded") };
}

export async function renamePasskey(call: AuthCaller, id: string, name: string): Promise<boolean> {
  return (await call({ path: "/passkey/update-passkey", body: { id, name } })).ok;
}

export async function removePasskey(call: AuthCaller, id: string): Promise<boolean> {
  return (await call({ path: "/passkey/delete-passkey", body: { id } })).ok;
}

export async function passkeyRows(userId: string): Promise<PasskeyRow[]> {
  return (await listPasskeys(db, userId)).map(toPasskeyRow);
}
