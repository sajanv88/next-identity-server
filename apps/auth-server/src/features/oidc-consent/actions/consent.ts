"use server";

import * as v from "valibot";
import { keepAdding } from "@/shared/auth/adding-account";
import { authPageHref } from "@/shared/auth/auth-pages";
import { authorizeUrlFrom, signedOidcQuery } from "@/shared/auth/oidc-query";
import { callAuth, continueTo } from "@/shared/auth/server-endpoint";
import { redirectToSafePath } from "@/shared/auth/session";
import { env } from "@/shared/config/env";
import { errorText } from "@/shared/i18n/messages";
import { getI18n } from "@/shared/i18n/server";
import { traceFlow } from "@/shared/telemetry/trace-flow";
import { fieldsOf, text } from "@/shared/validation/form-data";
import { ConsentDecisionSchema } from "../schemas/consent";
import { decide, signOutHere } from "../server/consent";
import type { ConsentState } from "../types";

// Better Auth authenticates (the session cookie) and checks the signed query; Next has checked
// the Origin; valibot checks the decision.

export async function consentAction(previous: ConsentState, form: FormData): Promise<ConsentState> {
  const attempt = previous.attempt + 1;
  const parsed = v.safeParse(ConsentDecisionSchema, fieldsOf(form));
  if (!parsed.success) return { status: "deciding", attempt };
  const answer = await traceFlow(
    "auth.consent",
    () =>
      decide(
        callAuth,
        parsed.output.decision === "allow",
        signedOidcQuery(text(form, "oidcQuery")),
      ),
    { "auth.consent.decision": parsed.output.decision },
  );
  if (!answer.ok) {
    const { t } = await getI18n();
    const { problem } = answer;
    return {
      status: "deciding",
      attempt,
      problem:
        problem.kind === "message"
          ? { kind: "message", text: errorText(t, problem.message) }
          : problem,
    };
  }
  return { status: "leaving", attempt, url: continueTo(answer.url).away };
}

/**
 * "Use another account": sign out, then start the app's request again (through sign-in). With
 * the account picker, signing out would end every account in the browser, so the other account
 * signs in instead, and the request goes on as it. Not the picker: by now the request may have
 * lost a prompt=login or max_age the account signed in had met, which another wouldn't.
 */
export async function switchAccountAction(form: FormData): Promise<void> {
  const oidcQuery = signedOidcQuery(text(form, "oidcQuery"));
  if (env().accountPicker && oidcQuery) {
    redirectToSafePath(authPageHref("login", keepAdding(oidcQuery, true)));
  }
  await traceFlow("auth.consent.switch_account", () => signOutHere(callAuth));
  redirectToSafePath(authorizeUrlFrom(oidcQuery) ?? "/");
}
