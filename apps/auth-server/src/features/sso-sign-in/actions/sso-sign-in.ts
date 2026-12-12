"use server";

import { db } from "@repo/db";
import { captchaToken, withCaptcha } from "@/shared/auth/captcha";
import { signedOidcQuery } from "@/shared/auth/oidc-query";
import { safeReturnPath } from "@/shared/auth/return-path";
import { callAuth } from "@/shared/auth/server-endpoint";
import { errorText, localizeErrors } from "@/shared/i18n/messages";
import { getI18n } from "@/shared/i18n/server";
import { traceFlow } from "@/shared/telemetry/trace-flow";
import { parseForm } from "@/shared/validation/field-errors";
import { text } from "@/shared/validation/form-data";
import { SsoSignInSchema } from "../schemas/sso-sign-in";
import { ssoTargets, startSsoSignIn } from "../server/sso-sign-in";
import type { SsoSignInState } from "../types";

// Public by nature, like the sign-in form: Next has checked the Origin, valibot the email,
// Turnstile the form; Better Auth rate-limits by client IP and checks the signed OIDC query.

export async function ssoSignInAction(
  previous: SsoSignInState,
  form: FormData,
): Promise<SsoSignInState> {
  const attempt = previous.attempt + 1;
  const email = text(form, "email");
  const { t } = await getI18n();
  const parsed = parseForm(SsoSignInSchema, { email });
  if (!parsed.ok) {
    return { status: "editing", attempt, email, error: localizeErrors(parsed.errors, t).email };
  }

  const oidcQuery = signedOidcQuery(text(form, "oidcQuery"));
  const returnTo = safeReturnPath(text(form, "returnTo"));
  const outcome = await traceFlow(
    "auth.sso.start",
    () =>
      startSsoSignIn(
        withCaptcha(callAuth, captchaToken(form)),
        db,
        { email: parsed.value.email, ...ssoTargets(oidcQuery, returnTo) },
        oidcQuery,
      ),
    { "auth.oidc_flow": oidcQuery !== "" },
  );
  if (outcome.kind === "redirect") {
    return { status: "leaving", attempt, url: outcome.url, providerName: outcome.providerName };
  }
  return {
    status: "editing",
    attempt,
    email,
    ...(outcome.kind === "no-provider"
      ? { error: errorText(t, "ssoNotHere") }
      : { formError: errorText(t, outcome.message) }),
  };
}
