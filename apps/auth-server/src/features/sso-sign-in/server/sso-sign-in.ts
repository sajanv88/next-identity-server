import "server-only";
import { type Executor, findSsoProviderForEmail } from "@repo/db";
import { authErrorMessage } from "@/shared/auth/auth-errors";
import { AUTH_PAGES } from "@/shared/auth/auth-pages";
import type { AuthCaller } from "@/shared/auth/endpoint";

const ACCOUNT_HOME = "/account/security";

export type SsoSignInOutcome =
  | { kind: "redirect"; url: string; providerName: string }
  | { kind: "no-provider" }
  | { kind: "failed"; message: string };

/**
 * Where the company's sign-in goes on to: `returnTo` when it worked, this page (with what it
 * was opened with) when it didn't. Inside an app's flow Better Auth goes on with the app's
 * request itself, from the signed query passed as `oauth_query`.
 */
export function ssoTargets(oidcQuery: string, returnTo: string) {
  const carry = oidcQuery || (returnTo === "/" ? "" : new URLSearchParams({ returnTo }).toString());
  return {
    callbackURL: returnTo === "/" ? ACCOUNT_HOME : returnTo,
    errorCallbackURL: carry ? `${AUTH_PAGES.sso}?${carry}` : AUTH_PAGES.sso,
  };
}

/**
 * The company's sign-in address for this email: from its domain, only when an enabled provider
 * has it verified. Better Auth sets the state cookie on this browser, which then goes there.
 */
export async function startSsoSignIn(
  call: AuthCaller,
  database: Executor,
  input: { email: string; callbackURL: string; errorCallbackURL: string },
  oauthQuery: string,
): Promise<SsoSignInOutcome> {
  const provider = await findSsoProviderForEmail(database, input.email);
  if (!provider) return { kind: "no-provider" };
  const result = await call({
    path: "/sign-in/sso",
    body: {
      providerId: provider.providerId,
      loginHint: input.email,
      callbackURL: input.callbackURL,
      errorCallbackURL: input.errorCallbackURL,
    },
    oauthQuery,
  });
  const url = result.ok ? result.data.url : undefined;
  if (typeof url === "string" && /^https?:\/\//.test(url)) {
    return { kind: "redirect", url, providerName: provider.name };
  }
  const fallback = "We couldn't reach your company's sign-in. Try again in a moment.";
  return {
    kind: "failed",
    message: result.ok ? fallback : authErrorMessage(result.error, fallback),
  };
}
