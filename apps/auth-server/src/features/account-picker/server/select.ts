import "server-only";
import { freshSignInAsked } from "@/shared/auth/account-picker";
import { removeAccount, switchAccount } from "@/shared/auth/account-switching";
import { type AuthCaller, continuationUrl } from "@/shared/auth/endpoint";
import { authorizeUrlFrom } from "@/shared/auth/oidc-query";

export type SelectOutcome = { kind: "continue"; url: string } | { kind: "restart"; url: string };

/** The app's request again, picker and all: what's offered then is what the browser has now. */
function askAgain(oauthQuery: string): string {
  return authorizeUrlFrom(oauthQuery) ?? "/";
}

/**
 * Continue as one of the accounts: the browser switches to it unless it's the active one, then
 * the OAuth plugin checks the signed query and that session, drops `select_account` and goes on
 * (consent, a step the account still owes such as setting up two-factor, or the app).
 *
 * Never to another account for a request that asked for a fresh sign-in: the active account met
 * it, and the plugin dropped it from the query (`freshSignInAsked`, account-picker.ts). The
 * picker never shows for one; this is for a query brought here from another page.
 */
export async function continueAs(
  call: AuthCaller,
  oauthQuery: string,
  choice: { sessionId: string; activeSessionId: string | undefined },
): Promise<SelectOutcome> {
  let after: string[] | undefined;
  if (choice.sessionId !== choice.activeSessionId) {
    if (freshSignInAsked(oauthQuery)) return { kind: "restart", url: askAgain(oauthQuery) };
    const switched = await switchAccount(call, choice.sessionId, oauthQuery);
    // That account's session ended since the page showed it.
    if (!switched?.ok) return { kind: "restart", url: askAgain(oauthQuery) };
    after = switched.setCookies;
  }
  const result = await call({
    path: "/oauth2/continue",
    body: { selected: true },
    oauthQuery,
    after,
  });
  const url = result.ok ? continuationUrl(result.data) : undefined;
  // An expired query or an ended session: the request again, which checks everything afresh.
  return url ? { kind: "continue", url } : { kind: "restart", url: askAgain(oauthQuery) };
}

/** Signs one account out of this browser, then the picker again (or sign-in, if none is left). */
export async function removeFromBrowser(
  call: AuthCaller,
  oauthQuery: string,
  sessionId: string,
): Promise<string> {
  await removeAccount(call, sessionId);
  return askAgain(oauthQuery);
}
