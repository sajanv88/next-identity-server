import type { BetterAuthPlugin } from "better-auth";
import { createAuthMiddleware } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { multiSession } from "better-auth/plugins";
import { REMEMBERED_ACCOUNT_COOKIE_MARK } from "./constants";

// More than one account in a browser (ACCOUNT_PICKER): Better Auth's multi-session plugin
// remembers each account's session in a cookie of its own, `<session cookie>_multi-<token>`,
// signed, beside the active session's cookie.

/** Accounts a browser remembers; a sign-in past this is active but not remembered. */
export const MAX_REMEMBERED_ACCOUNTS = 5;

const DOMAIN = /;\s*domain=[^;]*/i;
const LIFETIME = /;\s*(?:max-age|expires)=[^;]*/gi;
/** Better Auth's cookie for a session that ends with the browser ("keep me signed in" unchecked). */
const BROWSER_SESSION_MARK = "dont_remember";

const nameOf = (setCookie: string) => setCookie.slice(0, setCookie.indexOf("="));

function expires(setCookie: string): boolean {
  const value = setCookie.slice(setCookie.indexOf("=") + 1).split(";")[0];
  return value === "" || /;\s*max-age=0\s*(?:;|$)/i.test(setCookie);
}

/**
 * A remembered account's Set-Cookie without its Domain: host-only. For a session that ends
 * with the browser, one the response sets loses its lifetime too, so it ends with the browser
 * as well. Any other cookie, unchanged.
 */
export function hostOnlyRememberedAccount(setCookie: string, browserSession = false): string {
  if (!nameOf(setCookie).includes(REMEMBERED_ACCOUNT_COOKIE_MARK)) return setCookie;
  const hostOnly = setCookie.replace(DOMAIN, "");
  return browserSession && !expires(hostOnly) ? hostOnly.replace(LIFETIME, "") : hostOnly;
}

function rewrite(headers: Headers | null | undefined) {
  const cookies = headers?.getSetCookie() ?? [];
  if (!headers || !cookies.some((cookie) => cookie.includes(REMEMBERED_ACCOUNT_COOKIE_MARK))) {
    return;
  }
  const browserSession = cookies.some(
    (cookie) => nameOf(cookie).includes(BROWSER_SESSION_MARK) && !expires(cookie),
  );
  headers.delete("set-cookie");
  for (const cookie of cookies) {
    headers.append("set-cookie", hostOnlyRememberedAccount(cookie, browserSession));
  }
}

/** What Better Auth gives a session that ends with the browser; it isn't refreshed while active. */
const BROWSER_SESSION_SECONDS = 86_400;

/**
 * Whether a session was made to end with the browser, read from its row: Better Auth gives such
 * a session a day, and a kept one the session lifetime, which only grows. When the lifetime is a
 * day or less the two can't be told apart, so it's taken as ending with the browser.
 */
export function endsWithBrowser(
  session: { createdAt: Date | string; expiresAt: Date | string },
  expiresIn: number,
): boolean {
  if (expiresIn <= BROWSER_SESSION_SECONDS) return true;
  const seconds =
    (new Date(session.expiresAt).getTime() - new Date(session.createdAt).getTime()) / 1000;
  return seconds <= BROWSER_SESSION_SECONDS + 60;
}

/**
 * Switching, or removing the active account, sets the next one's session cookie by whatever the
 * browser's `dont_remember` cookie says, which is the last sign-in's choice. Each account keeps
 * its own: when they differ, the cookies are set again with the active account's.
 */
type AfterHook = NonNullable<NonNullable<BetterAuthPlugin["hooks"]>["after"]>[number];

const activeAccountKeepsItsChoice: AfterHook = {
  matcher: (ctx) =>
    ctx.path === "/multi-session/set-active" || ctx.path === "/multi-session/revoke",
  handler: createAuthMiddleware(async (ctx) => {
    const active = ctx.context.newSession;
    if (!active) return;
    const { sessionToken, sessionData, dontRememberToken } = ctx.context.authCookies;
    const choice = endsWithBrowser(active.session, ctx.context.sessionConfig.expiresIn);
    const browser = await ctx.getSignedCookie(dontRememberToken.name, ctx.context.secret);
    if (choice === Boolean(browser)) return;
    const names = [sessionToken.name, sessionData.name, dontRememberToken.name];
    const headers = ctx.context.responseHeaders;
    const kept = (headers?.getSetCookie() ?? []).filter((cookie) => {
      const name = nameOf(cookie);
      return !names.some((drop) => name === drop || name.startsWith(`${drop}.`));
    });
    headers?.delete("set-cookie");
    for (const cookie of kept) headers?.append("set-cookie", cookie);
    await setSessionCookie(ctx, active, choice);
  }),
};

/**
 * The plugin writes remembered accounts' cookies with the session cookie's default attributes:
 * on COOKIE_DOMAIN when it's set, and for days even when the session itself ends with the
 * browser. Sibling apps only ever need the active session, so every one the response sets or
 * expires loses its Domain; and one set beside a session that ends with the browser does too.
 */
function hostOnlyRememberedAccounts(): BetterAuthPlugin {
  return {
    id: "remembered-accounts-host-only",
    hooks: {
      after: [
        activeAccountKeepsItsChoice,
        {
          matcher: () => true,
          handler: createAuthMiddleware(async (ctx) => {
            rewrite(ctx.context.responseHeaders);
            rewrite((ctx as { responseHeaders?: Headers }).responseHeaders);
          }),
        },
      ],
    },
  };
}

/** The plugins, only with the account picker on. After every plugin that creates sessions. */
export function rememberedAccountPlugins(enabled: boolean): BetterAuthPlugin[] {
  return enabled
    ? [multiSession({ maximumSessions: MAX_REMEMBERED_ACCOUNTS }), hostOnlyRememberedAccounts()]
    : [];
}
