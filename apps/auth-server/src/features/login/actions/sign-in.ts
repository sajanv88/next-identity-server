"use server";

import { redirect } from "next/navigation";
import { authPageHref } from "@/shared/auth/auth-pages";
import { captchaToken, withCaptcha } from "@/shared/auth/captcha";
import { signedOidcQuery } from "@/shared/auth/oidc-query";
import { safeReturnPath } from "@/shared/auth/return-path";
import { callAuth, continueTo } from "@/shared/auth/server-endpoint";
import { redirectToSafePath } from "@/shared/auth/session";
import { errorText, localizeErrors } from "@/shared/i18n/messages";
import { getI18n } from "@/shared/i18n/server";
import { traceFlow } from "@/shared/telemetry/trace-flow";
import { parseForm } from "@/shared/validation/field-errors";
import { fieldsOf, text } from "@/shared/validation/form-data";
import { LoginSchema } from "../schemas/login";
import { signIn } from "../server/sign-in";
import type { LoginState } from "../types";

// Public by nature: Next has checked the Origin, valibot the fields, Better Auth rate-limits by
// client IP and checks the signed OIDC query itself.

export async function signInAction(previous: LoginState, form: FormData): Promise<LoginState> {
  const attempt = previous.attempt + 1;
  const email = text(form, "email");
  const oidcQuery = signedOidcQuery(text(form, "oidcQuery"));
  const returnTo = safeReturnPath(text(form, "returnTo"));

  const { t } = await getI18n();
  const parsed = parseForm(LoginSchema, fieldsOf(form));
  if (!parsed.ok) {
    return { status: "editing", attempt, email, errors: localizeErrors(parsed.errors, t) };
  }

  const outcome = await traceFlow(
    "auth.login",
    () => signIn(withCaptcha(callAuth, captchaToken(form)), parsed.value, oidcQuery),
    { "auth.oidc_flow": oidcQuery !== "" },
  );
  switch (outcome.kind) {
    case "problem": {
      const { problem } = outcome;
      return {
        status: "editing",
        attempt,
        email,
        errors: {},
        problem:
          problem.kind === "message"
            ? { kind: "message", text: errorText(t, problem.message) }
            : problem,
      };
    }
    case "two-factor": {
      // /two-factor keeps what this page was opened with, so verifying resumes the same way.
      const carry =
        oidcQuery || (returnTo === "/" ? "" : new URLSearchParams({ returnTo }).toString());
      return redirect(authPageHref("twoFactor", carry));
    }
    case "continue":
      return { status: "leaving", attempt, url: continueTo(outcome.url).away };
    case "signed-in":
      return redirectToSafePath(returnTo);
  }
}
