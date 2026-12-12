"use server";

import { refresh } from "next/cache";
import { SECURITY_PAGES } from "@/shared/auth/account-pages";
import { captchaToken, withCaptcha } from "@/shared/auth/captcha";
import { callAuth } from "@/shared/auth/server-endpoint";
import { requireSession } from "@/shared/auth/session";
import { errorText, localizeErrors } from "@/shared/i18n/messages";
import { getI18n } from "@/shared/i18n/server";
import { traceFlow } from "@/shared/telemetry/trace-flow";
import { parseForm } from "@/shared/validation/field-errors";
import { text } from "@/shared/validation/form-data";
import { ChangePasswordSchema, crossFieldErrors } from "../schemas/account";
import { changePassword } from "../server/password";
import type { ChangePasswordState } from "../types";

// The session (Next has checked the Origin), valibot, then Better Auth, which checks the
// current password and rate-limits.
export async function changePasswordAction(
  previous: ChangePasswordState,
  form: FormData,
): Promise<ChangePasswordState> {
  await requireSession(SECURITY_PAGES.password);
  const attempt = previous.attempt + 1;
  const { t } = await getI18n();
  const parsed = parseForm(ChangePasswordSchema, {
    currentPassword: text(form, "currentPassword"),
    newPassword: text(form, "newPassword"),
    confirmPassword: text(form, "confirmPassword"),
  });
  const errors = parsed.ok ? crossFieldErrors(parsed.value) : parsed.errors;
  if (!parsed.ok || Object.keys(errors).length > 0) {
    return { attempt, errors: localizeErrors(errors, t) };
  }

  const outcome = await traceFlow("account.password.change", () =>
    changePassword(withCaptcha(callAuth, captchaToken(form)), parsed.value),
  );
  switch (outcome.kind) {
    case "changed":
      // The session list now has this session only.
      refresh();
      return { attempt, errors: {}, changed: true };
    case "field":
      return { attempt, errors: { [outcome.field]: errorText(t, outcome.message) } };
    case "failed":
      return { attempt, errors: {}, formError: errorText(t, outcome.message) };
  }
}
