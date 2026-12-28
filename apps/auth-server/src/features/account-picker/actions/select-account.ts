"use server";

import * as v from "valibot";
import { signedOidcQuery } from "@/shared/auth/oidc-query";
import { callAuth, continueTo } from "@/shared/auth/server-endpoint";
import { getSession, redirectToSafePath } from "@/shared/auth/session";
import { traceFlow } from "@/shared/telemetry/trace-flow";
import { text } from "@/shared/validation/form-data";
import { AccountChoiceSchema } from "../schemas/choice";
import { continueAs, removeFromBrowser } from "../server/select";
import type { SelectAccountState } from "../types";

// Better Auth authenticates (the session cookies) and checks the signed query, which comes from
// a hidden field and goes through signedOidcQuery again; the account is found again among this
// browser's own remembered sessions; Next has checked the Origin.

function readChoice(form: FormData) {
  const oauthQuery = signedOidcQuery(text(form, "oidcQuery"));
  const choice = v.safeParse(AccountChoiceSchema, { sessionId: text(form, "sessionId") });
  if (!oauthQuery) redirectToSafePath("/");
  return { oauthQuery, sessionId: choice.success ? choice.output.sessionId : undefined };
}

export async function selectAccountAction(
  previous: SelectAccountState,
  form: FormData,
): Promise<SelectAccountState> {
  const { oauthQuery, sessionId } = readChoice(form);
  if (!sessionId) return { status: "choosing", attempt: previous.attempt + 1 };
  const activeSessionId = (await getSession())?.session.id;
  const outcome = await traceFlow("auth.select_account", () =>
    continueAs(callAuth, oauthQuery, { sessionId, activeSessionId }),
  );
  if (outcome.kind === "restart") redirectToSafePath(outcome.url);
  return { status: "leaving", attempt: previous.attempt + 1, url: continueTo(outcome.url).away };
}

export async function removeAccountAction(form: FormData): Promise<void> {
  const { oauthQuery, sessionId } = readChoice(form);
  if (!sessionId) redirectToSafePath("/");
  const url = await traceFlow("auth.select_account.remove", () =>
    removeFromBrowser(callAuth, oauthQuery, sessionId),
  );
  redirectToSafePath(url);
}
