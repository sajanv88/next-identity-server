import "server-only";
import { authPageHref } from "@/shared/auth/auth-pages";
import {
  authorizeUrlFrom,
  type SearchParamsInput,
  signedOidcQuery,
} from "@/shared/auth/oidc-query";
import { safeReturnPath } from "@/shared/auth/return-path";
import { getSession, redirectToSafePath } from "@/shared/auth/session";
import type { SsoSignInContext } from "../types";
import { ssoProblem } from "./problems";

type SearchParams = Record<string, string | string[] | undefined>;

/**
 * What /login/sso needs from its query: the app's signed request or a returnTo (carried from
 * /login), and `error` when the company's sign-in sent the browser back here. The error isn't
 * part of the app's signed request, which wouldn't verify with it.
 *
 * Signed in already: on with the app's request (unless it asked for prompt=login), or to
 * returnTo, as on /login.
 */
export async function ssoSignInPageContext(searchParams: SearchParams): Promise<SsoSignInContext> {
  const { error, error_description: _description, ...query } = searchParams;
  const input: SearchParamsInput = query;
  const oidcQuery = signedOidcQuery(input);
  const returnTo = safeReturnPath(query.returnTo);

  if (await getSession()) {
    const restart = authorizeUrlFrom(input);
    const prompt = new URLSearchParams(oidcQuery).get("prompt");
    if (restart && !prompt?.split(" ").includes("login")) redirectToSafePath(restart);
    if (!restart) redirectToSafePath(returnTo);
  }

  const carry = oidcQuery || (returnTo === "/" ? "" : new URLSearchParams({ returnTo }).toString());
  return {
    oidcQuery,
    returnTo,
    loginHref: authPageHref("login", carry),
    problem: typeof error === "string" ? ssoProblem(error) : undefined,
  };
}
