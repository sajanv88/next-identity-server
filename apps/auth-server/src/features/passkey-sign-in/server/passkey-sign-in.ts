import "server-only";
import type { PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/browser";
import { authErrorKey, isDisabledAccount } from "@/shared/auth/auth-errors";
import { type AuthCaller, continuationUrl, type EndpointError } from "@/shared/auth/endpoint";
import type { PasskeyAssertion } from "../schemas/passkey-sign-in";
import type { PasskeySignInRefusal } from "../types";

export type PasskeySignInOutcome =
  | { kind: "continue"; url: string }
  | { kind: "signed-in" }
  | { kind: "problem"; problem: PasskeySignInRefusal };

function problemFor(error: EndpointError): PasskeySignInRefusal {
  if (error.error === "invalid_signature") return { kind: "expired" };
  if (isDisabledAccount(error)) return { kind: "message", message: "accountDisabled" };
  if (error.code === "PASSKEY_NOT_FOUND") return { kind: "message", message: "passkeyUnknown" };
  return { kind: "message", message: authErrorKey(error, "passkeyFailed") };
}

/** A fresh challenge, kept by Better Auth behind a cookie, for the browser to sign. */
export async function passkeySignInOptions(
  call: AuthCaller,
): Promise<PublicKeyCredentialRequestOptionsJSON | undefined> {
  const result = await call({ path: "/passkey/generate-authenticate-options", method: "GET" });
  if (!result.ok || typeof result.data.challenge !== "string") return undefined;
  return result.data as unknown as PublicKeyCredentialRequestOptionsJSON;
}

/** The signed challenge, inside an app's flow when `oauthQuery` is the signed request. */
export async function passkeySignIn(
  call: AuthCaller,
  response: PasskeyAssertion,
  oauthQuery: string,
): Promise<PasskeySignInOutcome> {
  const result = await call({
    path: "/passkey/verify-authentication",
    body: { response },
    oauthQuery,
  });
  if (!result.ok) return { kind: "problem", problem: problemFor(result.error) };
  const url = continuationUrl(result.data);
  return url ? { kind: "continue", url } : { kind: "signed-in" };
}
