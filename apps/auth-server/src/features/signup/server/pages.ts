import "server-only";
import {
  authorizeUrlFrom,
  loginHintOf,
  type SearchParamsInput,
  signedOidcQuery,
} from "@/shared/auth/oidc-query";
import { getSession, redirectToSafePath } from "@/shared/auth/session";
import type { SignUpContext } from "../types";

const ACCOUNT_HOME = "/account/security";

/**
 * What the sign-up page needs. Someone already signed in doesn't need it: they go on with the
 * authorization request they came with (without `prompt=create`, an invitation's, which would
 * send them back here), or to their account. An app's `login_hint` fills in the email.
 */
export async function signUpPageContext(searchParams: SearchParamsInput): Promise<SignUpContext> {
  const resume = authorizeUrlFrom(searchParams, { withoutPrompts: ["create"] });
  if (await getSession()) redirectToSafePath(resume ?? ACCOUNT_HOME);
  // The confirmation link signs the user in, so the resumed request needs no new login.
  const next = authorizeUrlFrom(searchParams, { freshSignIn: true }) ?? ACCOUNT_HOME;
  const oidcQuery = signedOidcQuery(searchParams);
  return { oidcQuery, next, email: loginHintOf(oidcQuery) ?? "" };
}

/**
 * Where a confirmation link lands, after Better Auth has checked it. Confirmed (and signed in):
 * on to `next`. Otherwise Better Auth added `error`, and the page explains and offers a new
 * link that comes back to the same `next`.
 */
export async function verifyEmailPageContext(
  searchParams: Record<string, string | string[] | undefined>,
): Promise<{ next: string }> {
  const next = typeof searchParams.next === "string" ? searchParams.next : ACCOUNT_HOME;
  if (!searchParams.error) redirectToSafePath(next);
  return { next };
}
