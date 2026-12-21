"use server";

import type { PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/browser";
import * as v from "valibot";
import { signedOidcQuery } from "@/shared/auth/oidc-query";
import { safeReturnPath } from "@/shared/auth/return-path";
import { callAuth, continueTo } from "@/shared/auth/server-endpoint";
import { redirectToSafePath } from "@/shared/auth/session";
import { env } from "@/shared/config/env";
import { errorText } from "@/shared/i18n/messages";
import { getI18n } from "@/shared/i18n/server";
import { traceFlow } from "@/shared/telemetry/trace-flow";
import { PasskeySignInSchema } from "../schemas/passkey-sign-in";
import { passkeySignIn, passkeySignInOptions } from "../server/passkey-sign-in";
import type { PasskeySignInState } from "../types";

// Public by nature, like the sign-in form: Next has checked the Origin, valibot the answer's
// shape, Better Auth rate-limits by client IP, checks the signature and the signed OIDC query.

export async function passkeySignInOptionsAction(): Promise<PublicKeyCredentialRequestOptionsJSON | null> {
  if (!env().passkeys) return null;
  return (await passkeySignInOptions(callAuth)) ?? null;
}

export async function passkeySignInAction(input: unknown): Promise<PasskeySignInState> {
  const { t } = await getI18n();
  const parsed = v.safeParse(PasskeySignInSchema, input);
  if (!env().passkeys || !parsed.success) {
    return { status: "failed", message: errorText(t, "passkeyFailed"), expired: false };
  }
  const oidcQuery = signedOidcQuery(parsed.output.oidcQuery);
  const returnTo = safeReturnPath(parsed.output.returnTo);

  const outcome = await traceFlow(
    "auth.passkey.sign_in",
    () => passkeySignIn(callAuth, parsed.output.response, oidcQuery),
    { "auth.oidc_flow": oidcQuery !== "" },
  );
  switch (outcome.kind) {
    case "problem":
      return outcome.problem.kind === "expired"
        ? { status: "failed", message: t.common.requestExpired.body, expired: true }
        : { status: "failed", message: errorText(t, outcome.problem.message), expired: false };
    case "continue":
      return { status: "leaving", url: continueTo(outcome.url).away };
    case "signed-in":
      return redirectToSafePath(returnTo);
  }
}
