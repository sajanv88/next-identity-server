"use server";

import { redirect } from "next/navigation";
import { SECURITY_PAGES } from "@/shared/auth/account-pages";
import { AUTH_PAGES } from "@/shared/auth/auth-pages";
import { captchaToken, withCaptcha } from "@/shared/auth/captcha";
import { callAuth } from "@/shared/auth/server-endpoint";
import { requireSession } from "@/shared/auth/session";
import { errorText, localizeErrors } from "@/shared/i18n/messages";
import { getI18n } from "@/shared/i18n/server";
import { traceFlow } from "@/shared/telemetry/trace-flow";
import { parseForm } from "@/shared/validation/field-errors";
import { message } from "@/shared/validation/fields";
import { text } from "@/shared/validation/form-data";
import { DeleteAccountSchema } from "../schemas/account";
import { deleteOwnAccount } from "../server/delete-account";
import type { DeleteAccountState } from "../types";

// The session (Next has checked the Origin), valibot, then Better Auth, which checks the
// password and rate-limits; account-policy.ts refuses admins and managed accounts.
export async function deleteAccountAction(
  previous: DeleteAccountState,
  form: FormData,
): Promise<DeleteAccountState> {
  const session = await requireSession(SECURITY_PAGES.password);
  const attempt = previous.attempt + 1;
  const { t } = await getI18n();
  const parsed = parseForm(DeleteAccountSchema, {
    confirmation: text(form, "confirmation"),
    password: text(form, "password"),
  });
  if (!parsed.ok) return { attempt, errors: localizeErrors(parsed.errors, t) };

  const outcome = await traceFlow("account.delete", () =>
    deleteOwnAccount(withCaptcha(callAuth, captchaToken(form)), session.user.email, parsed.value),
  );
  switch (outcome.kind) {
    case "deleted":
      // Better Auth expired the session cookie; callAuth copied that into this response.
      return redirect(AUTH_PAGES.accountDeleted);
    case "mismatch":
      return {
        attempt,
        errors: localizeErrors({ confirmation: message("confirmEmailMismatch") }, t),
      };
    case "field":
      return { attempt, errors: { [outcome.field]: errorText(t, outcome.message) } };
    case "failed":
      return { attempt, errors: {}, formError: errorText(t, outcome.message) };
  }
}
