"use server";

import { signedOidcQuery } from "@/shared/auth/oidc-query";
import { callAuth, continueTo } from "@/shared/auth/server-endpoint";
import { redirectToSafePath } from "@/shared/auth/session";
import { traceFlow } from "@/shared/telemetry/trace-flow";
import { text } from "@/shared/validation/form-data";
import { continueAsSignedIn, signOutForAnotherAccount } from "../server/select";
import type { SelectAccountState } from "../types";

// Better Auth authenticates (the session cookie) and checks the signed query, which comes from
// a hidden field and goes through signedOidcQuery again; Next has checked the Origin.

export async function selectAccountAction(
  previous: SelectAccountState,
  form: FormData,
): Promise<SelectAccountState> {
  const oauthQuery = signedOidcQuery(text(form, "oidcQuery"));
  if (!oauthQuery) redirectToSafePath("/");
  const outcome = await traceFlow("auth.select_account", () =>
    continueAsSignedIn(callAuth, oauthQuery),
  );
  if (outcome.kind === "restart") redirectToSafePath(outcome.url);
  return { status: "leaving", attempt: previous.attempt + 1, url: continueTo(outcome.url).away };
}

export async function anotherAccountAction(form: FormData): Promise<void> {
  const oauthQuery = signedOidcQuery(text(form, "oidcQuery"));
  if (!oauthQuery) redirectToSafePath("/");
  const url = await traceFlow("auth.select_account.switch_account", () =>
    signOutForAnotherAccount(callAuth, oauthQuery),
  );
  redirectToSafePath(url);
}
