import "server-only";
import { db, ssoProvidersReady } from "@repo/db";
import { addingAccount, keepAdding } from "@/shared/auth/adding-account";
import { authPageHref } from "@/shared/auth/auth-pages";
import {
  authorizeUrlFrom,
  promptsOf,
  type SearchParamsInput,
  signedOidcQuery,
} from "@/shared/auth/oidc-query";
import { safeReturnPath } from "@/shared/auth/return-path";
import { getSession, redirectToSafePath } from "@/shared/auth/session";
import type { LoginContext } from "../types";

type SearchParams = Record<string, string | string[] | undefined>;

/**
 * What the login page needs, from its query: Better Auth's signed authorization query when an
 * app sent the browser here, or a returnTo from this server's own pages.
 *
 * The sibling pages (magic link, forgot password) carry the signed query or returnTo on.
 *
 * Someone already signed in skips the form: on with the authorization request (unless the app
 * asked for prompt=login, which means sign in again), or to returnTo. Not while adding another
 * account (`add=1`, with the account picker).
 *
 * An invitation's request (prompt=create) reaches here from the sign-up page's "Sign in": it's
 * asked again without `create`, or signing in would land back on sign-up.
 */
export async function loginPageContext(shown: SearchParams): Promise<LoginContext> {
  const { query: searchParams, adding } = addingAccount(shown);
  const query: SearchParamsInput = searchParams;
  const oidcQuery = signedOidcQuery(query);
  if (promptsOf(oidcQuery).has("create")) {
    redirectToSafePath(authorizeUrlFrom(query, { withoutPrompts: ["create"] }) ?? "/login");
  }
  const restartUrl = authorizeUrlFrom(query);
  const returnTo = safeReturnPath(searchParams.returnTo);

  if (!adding && (await getSession())) {
    const reauthenticate = new URLSearchParams(oidcQuery)
      .get("prompt")
      ?.split(" ")
      .includes("login");
    if (restartUrl && !reauthenticate) redirectToSafePath(restartUrl);
    if (!restartUrl) redirectToSafePath(returnTo);
  }

  // What the sibling pages need to carry on from here.
  const carry = oidcQuery || (returnTo === "/" ? "" : new URLSearchParams({ returnTo }).toString());
  return {
    oidcQuery,
    returnTo,
    restartUrl,
    signUpHref: authPageHref("signup", oidcQuery),
    magicLinkHref: authPageHref("magicLink", keepAdding(carry, adding)),
    ssoHref: (await ssoProvidersReady(db))
      ? authPageHref("sso", keepAdding(carry, adding))
      : undefined,
    forgotPasswordHref: authPageHref("forgotPassword", carry),
  };
}
