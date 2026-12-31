"use server";

import { db } from "@repo/db";
import { refresh } from "next/cache";
import { getWebhookEvents } from "@/shared/auth/auth";
import { CAPTCHA_MESSAGE } from "@/shared/auth/auth-errors";
import { callAuth } from "@/shared/auth/server-endpoint";
import { requireAdmin } from "@/shared/auth/session";
import { env } from "@/shared/config/env";
import { sendEmailInBackground } from "@/shared/email";
import { getLocaleSettings } from "@/shared/i18n/settings-cache";
import { formPassesTurnstile } from "@/shared/security/turnstile-form";
import { traceFlow } from "@/shared/telemetry/trace-flow";
import { parseForm } from "@/shared/validation/field-errors";
import { text } from "@/shared/validation/form-data";
import { REQUESTS_PATH } from "../paths";
import { REQUEST_PROBLEMS } from "../problems";
import { DecideRequestSchema } from "../schemas/requests";
import { decideRequest } from "../server/requests";
import type { DecideRequestState } from "../types";

// The requests screen's one action: an admin approves or denies what a service asked the
// management API to do. The admin session (Next has already checked the request's Origin),
// Turnstile (the note is typed), valibot, then decideRequest, which carries an approval out
// through Better Auth's admin endpoints with this admin's session.

export async function decideRequestAction(
  previous: DecideRequestState,
  form: FormData,
): Promise<DecideRequestState> {
  const session = await requireAdmin(REQUESTS_PATH);
  const values = { note: text(form, "note") };
  const attempt = previous.attempt + 1;

  const parsed = parseForm(DecideRequestSchema, {
    requestId: text(form, "requestId"),
    decision: text(form, "decision"),
    ...values,
  });
  if (!parsed.ok) {
    const { requestId, decision, ...errors } = parsed.errors;
    return {
      attempt,
      values,
      errors,
      ...(requestId || decision ? { formError: REQUEST_PROBLEMS["not-found"] } : {}),
    };
  }
  if (!(await formPassesTurnstile(form))) {
    return { attempt, values, formError: CAPTCHA_MESSAGE };
  }

  const result = await traceFlow(
    parsed.value.decision === "approve"
      ? "admin.management_request.approve"
      : "admin.management_request.deny",
    () =>
      decideRequest(
        {
          call: callAuth,
          db,
          actor: { userId: session.user.id },
          sendEmail: sendEmailInBackground,
          env: env(),
          localeSettings: getLocaleSettings,
          webhooks: getWebhookEvents(),
        },
        parsed.value,
      ),
    { "admin.management_request.id": parsed.value.requestId },
  );
  if (!result.ok) return { attempt, values, formError: REQUEST_PROBLEMS[result.problem] };
  refresh();
  return { attempt, values: { note: "" }, done: true };
}
