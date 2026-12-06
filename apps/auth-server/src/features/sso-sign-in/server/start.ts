import "server-only";
import { db } from "@repo/db";
import type { Route } from "next";
import { redirect } from "next/navigation";
import { AUTH_PAGES } from "@/shared/auth/auth-pages";
import { signedOidcQuery } from "@/shared/auth/oidc-query";
import { callAuth } from "@/shared/auth/server-endpoint";
import { traceFlow } from "@/shared/telemetry/trace-flow";
import { loginHintOf } from "./pages";
import { ssoTargets, startSsoSignIn } from "./sso-sign-in";

/**
 * GET /login/sso/start: an app's sign-in that names someone at a company with a provider, on
 * to the company's sign-in without asking for the email again. A route handler, as the state
 * cookie Better Auth sets can only be set here or in an action. Anything that doesn't go
 * through lands on /login/sso, where the email can be typed.
 */
export async function startCompanySignIn(searchParams: URLSearchParams): Promise<never> {
  const oidcQuery = signedOidcQuery(searchParams.toString());
  const hint = loginHintOf(oidcQuery);
  if (hint) {
    const outcome = await traceFlow(
      "auth.sso.start",
      () => startSsoSignIn(callAuth, db, { email: hint, ...ssoTargets(oidcQuery, "/") }, oidcQuery),
      { "auth.oidc_flow": true },
    );
    if (outcome.kind === "redirect") redirect(outcome.url as Route);
  }
  redirect((oidcQuery ? `${AUTH_PAGES.sso}?${oidcQuery}` : AUTH_PAGES.sso) as Route);
}
