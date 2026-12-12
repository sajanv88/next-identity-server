"use server";

import { signedOidcQuery } from "@/shared/auth/oidc-query";
import { safeReturnPath } from "@/shared/auth/return-path";
import { callAuth } from "@/shared/auth/server-endpoint";
import { configuredSocialProviders } from "@/shared/auth/social-providers";
import { env } from "@/shared/config/env";
import { errorText } from "@/shared/i18n/messages";
import { getI18n } from "@/shared/i18n/server";
import { traceFlow } from "@/shared/telemetry/trace-flow";
import { parseForm } from "@/shared/validation/field-errors";
import { fieldsOf, text } from "@/shared/validation/form-data";
import { SocialSignInSchema } from "../schemas/social-sign-in";
import { socialTargets, startSocialSignIn } from "../server/social-sign-in";
import type { SocialSignInState } from "../types";

// Public by nature, like the sign-in form: Next has checked the Origin, valibot the provider,
// Better Auth rate-limits by client IP and checks the signed OIDC query itself.

export async function socialSignInAction(
  previous: SocialSignInState,
  form: FormData,
): Promise<SocialSignInState> {
  const attempt = previous.attempt + 1;
  const parsed = parseForm(SocialSignInSchema, fieldsOf(form));
  const provider = parsed.ok
    ? configuredSocialProviders(env().social).find((item) => item.id === parsed.value.provider)
    : undefined;
  const { t } = await getI18n();
  if (!provider) {
    return { status: "failed", attempt, message: errorText(t, "socialUnavailable") };
  }

  const oidcQuery = signedOidcQuery(text(form, "oidcQuery"));
  const returnTo = safeReturnPath(text(form, "returnTo"));
  const outcome = await traceFlow(
    "auth.social.start",
    () =>
      startSocialSignIn(
        callAuth,
        { provider: provider.id, ...socialTargets(oidcQuery, returnTo) },
        oidcQuery,
      ),
    { "auth.provider": provider.id, "auth.oidc_flow": oidcQuery !== "" },
  );
  if (outcome.kind === "failed") {
    return { status: "failed", attempt, message: errorText(t, outcome.message) };
  }
  return { status: "leaving", attempt, url: outcome.url, providerName: provider.name };
}
