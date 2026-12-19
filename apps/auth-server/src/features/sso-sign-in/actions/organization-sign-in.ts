"use server";

import { db } from "@repo/db";
import { captchaToken, withCaptcha } from "@/shared/auth/captcha";
import { signedOidcQuery } from "@/shared/auth/oidc-query";
import { callAuth } from "@/shared/auth/server-endpoint";
import { errorText } from "@/shared/i18n/messages";
import { getI18n } from "@/shared/i18n/server";
import { traceFlow } from "@/shared/telemetry/trace-flow";
import { text } from "@/shared/validation/form-data";
import { loginHintOf, organizationHintOf } from "../server/pages";
import { ssoTargets, startOrganizationSignIn } from "../server/sso-sign-in";
import type { OrganizationSignInState } from "../types";

// Public like the sign-in form: Turnstile on the form, Better Auth checks the signed query.

export async function organizationSignInAction(
  previous: OrganizationSignInState,
  form: FormData,
): Promise<OrganizationSignInState> {
  const attempt = previous.attempt + 1;
  const { t } = await getI18n();
  const oidcQuery = signedOidcQuery(text(form, "oidcQuery"));
  const organizationId = organizationHintOf(oidcQuery);
  if (!organizationId) return { status: "failed", attempt, message: errorText(t, "ssoNotHere") };

  const outcome = await traceFlow(
    "auth.sso.start",
    () =>
      startOrganizationSignIn(
        withCaptcha(callAuth, captchaToken(form)),
        db,
        { organizationId, loginHint: loginHintOf(oidcQuery), ...ssoTargets(oidcQuery, "/") },
        oidcQuery,
      ),
    { "auth.oidc_flow": true },
  );
  if (outcome.kind === "redirect") {
    return { status: "leaving", attempt, url: outcome.url, providerName: outcome.providerName };
  }
  const message = outcome.kind === "no-provider" ? "ssoNotHere" : outcome.message;
  return { status: "failed", attempt, message: errorText(t, message) };
}
