import type { BetterAuthPlugin } from "better-auth";
import { createAuthMiddleware } from "better-auth/api";
import { multiSession } from "better-auth/plugins";
import { REMEMBERED_ACCOUNT_COOKIE_MARK } from "./constants";

// More than one account in a browser (ACCOUNT_PICKER): Better Auth's multi-session plugin
// remembers each account's session in a cookie of its own, `<session cookie>_multi-<token>`,
// signed, beside the active session's cookie.

/** Accounts a browser remembers; a sign-in past this is active but not remembered. */
export const MAX_REMEMBERED_ACCOUNTS = 5;

const DOMAIN = /;\s*domain=[^;]*/i;

/** A remembered account's Set-Cookie without its Domain: host-only. Any other, unchanged. */
export function hostOnlyRememberedAccount(setCookie: string): string {
  const name = setCookie.slice(0, setCookie.indexOf("="));
  return name.includes(REMEMBERED_ACCOUNT_COOKIE_MARK) ? setCookie.replace(DOMAIN, "") : setCookie;
}

function rewrite(headers: Headers | null | undefined) {
  const cookies = headers?.getSetCookie() ?? [];
  if (!headers || !cookies.some((cookie) => cookie.includes(REMEMBERED_ACCOUNT_COOKIE_MARK))) {
    return;
  }
  headers.delete("set-cookie");
  for (const cookie of cookies) headers.append("set-cookie", hostOnlyRememberedAccount(cookie));
}

/**
 * The plugin writes remembered accounts' cookies with the session cookie's attributes, so on
 * COOKIE_DOMAIN when it's set. Sibling apps there only ever need the active session, so these
 * are kept to this host: every one the response sets or expires loses its Domain.
 */
function hostOnlyRememberedAccounts(): BetterAuthPlugin {
  return {
    id: "remembered-accounts-host-only",
    hooks: {
      after: [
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
