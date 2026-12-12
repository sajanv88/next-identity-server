"use server";

import { captchaToken, withCaptcha } from "@/shared/auth/captcha";
import { safeReturnPath } from "@/shared/auth/return-path";
import { callAuth } from "@/shared/auth/server-endpoint";
import { errorText, localizeErrors } from "@/shared/i18n/messages";
import { getI18n } from "@/shared/i18n/server";
import { traceFlow } from "@/shared/telemetry/trace-flow";
import { parseForm } from "@/shared/validation/field-errors";
import { text, texts } from "@/shared/validation/form-data";
import { ResendVerificationSchema, SignUpSchema } from "../schemas/signup";
import { resendVerification, signUp } from "../server/sign-up";
import type { ResendVerificationState, SignUpState } from "../types";

// Public by nature (no session to check): Next has checked the request's Origin, valibot checks
// the fields, and Better Auth rate-limits by client IP.

export async function signUpAction(previous: SignUpState, form: FormData): Promise<SignUpState> {
  const attempt = previous.attempt + 1;
  const values = texts(form, ["name", "email"]);
  // Where the confirmation link goes on to: a path on this server, whatever was posted.
  const next = safeReturnPath(text(form, "next"));
  const { t } = await getI18n();
  const parsed = parseForm(SignUpSchema, { ...values, password: text(form, "password") });
  if (!parsed.ok) {
    return { status: "editing", attempt, values, errors: localizeErrors(parsed.errors, t) };
  }

  const outcome = await traceFlow("auth.signup", () =>
    signUp(withCaptcha(callAuth, captchaToken(form)), parsed.value, next),
  );
  switch (outcome.kind) {
    case "sent":
      return { status: "sent", attempt, email: parsed.value.email };
    case "field":
      return {
        status: "editing",
        attempt,
        values,
        errors: localizeErrors({ [outcome.field]: outcome.message }, t),
      };
    case "failed":
      return {
        status: "editing",
        attempt,
        values,
        errors: {},
        formError: errorText(t, outcome.message),
      };
  }
}

export async function resendVerificationAction(
  previous: ResendVerificationState,
  form: FormData,
): Promise<ResendVerificationState> {
  const attempt = previous.attempt + 1;
  const email = text(form, "email");
  const { t } = await getI18n();
  const parsed = parseForm(ResendVerificationSchema, { email });
  if (!parsed.ok) {
    return { status: "editing", attempt, email, error: localizeErrors(parsed.errors, t).email };
  }
  const outcome = await traceFlow("auth.signup.resend_verification", () =>
    resendVerification(
      withCaptcha(callAuth, captchaToken(form)),
      parsed.value.email,
      safeReturnPath(text(form, "next")),
    ),
  );
  return outcome.kind === "sent"
    ? { status: "sent", attempt, email: parsed.value.email }
    : { status: "editing", attempt, email, formError: errorText(t, outcome.message) };
}
