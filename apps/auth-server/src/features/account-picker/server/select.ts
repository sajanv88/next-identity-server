import "server-only";
import { type AuthCaller, continuationUrl } from "@/shared/auth/endpoint";
import { authorizeUrlFrom } from "@/shared/auth/oidc-query";

export type SelectOutcome = { kind: "continue"; url: string } | { kind: "restart"; url: string };

/** The app's request without the picker: what it becomes once an account is chosen. */
function withoutPicker(oauthQuery: string): string {
  return authorizeUrlFrom(oauthQuery, { withoutPrompts: ["select_account"] }) ?? "/";
}

/**
 * "Continue as …": the OAuth plugin checks the signed query and the session, drops
 * `select_account` and goes on with the request (consent, or the app with a code).
 */
export async function continueAsSignedIn(
  call: AuthCaller,
  oauthQuery: string,
): Promise<SelectOutcome> {
  const result = await call({ path: "/oauth2/continue", body: { selected: true }, oauthQuery });
  const url = result.ok ? continuationUrl(result.data) : undefined;
  // An expired query or an ended session: the request again, which checks everything afresh.
  return url ? { kind: "continue", url } : { kind: "restart", url: withoutPicker(oauthQuery) };
}

/**
 * "Use another account": sign out, then the request again through sign-in. Signing in is the
 * choice, so the picker isn't asked for again. If the sign-out fails, the picker comes back:
 * without it the request would go on as the account still signed in.
 */
export async function signOutForAnotherAccount(
  call: AuthCaller,
  oauthQuery: string,
): Promise<string> {
  const signedOut = await call({ path: "/sign-out" });
  return signedOut.ok ? withoutPicker(oauthQuery) : (authorizeUrlFrom(oauthQuery) ?? "/");
}
