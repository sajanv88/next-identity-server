import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { AUTH_PAGES } from "./auth-pages";

/**
 * The OAuth plugin's account picker, only with ACCOUNT_PICKER. Without it the plugin refuses
 * `prompt=select_account`. Only an app that asks gets the page.
 */
export function selectAccountOptions(enabled: boolean) {
  return enabled
    ? { selectAccount: { page: AUTH_PAGES.selectAccount, shouldRedirect: () => false } }
    : {};
}

/**
 * A request that asks for a fresh sign-in (`prompt=login` or `max_age`) gets the login page
 * instead of the picker: signing in is the choice of account then. The plugin checks `max_age`
 * against the active session and drops it before the picker, so a switch to another remembered
 * account would skip it. So a request with `select_account` never carried such a demand.
 */
export function freshSignInOverPicker<T extends Record<string, unknown>>(
  parameters: T,
): T | undefined {
  const prompts = typeof parameters.prompt === "string" ? parameters.prompt.split(" ") : [];
  if (!prompts.includes("select_account")) return undefined;
  const fresh = prompts.includes("login") || parameters.max_age !== undefined;
  if (!fresh) return undefined;
  const kept = prompts.filter((value) => value && value !== "select_account" && value !== "login");
  return { ...parameters, prompt: ["login", ...kept].join(" ") };
}

/** The pushed request's parameters, under the same rule. */
export function pickerSafeResolver<
  R extends (input: never) => Promise<Record<string, string> | null>,
>(resolve: R, enabled: boolean): R {
  if (!enabled) return resolve;
  return (async (input: Parameters<R>[0]) => {
    const parameters = await resolve(input);
    return parameters ? (freshSignInOverPicker(parameters) ?? parameters) : null;
  }) as R;
}

/**
 * Before the OAuth plugin, which records any signed `oauth_query` it sees and, once a response
 * sets a session cookie, goes on with that request as a sign-in, `prompt=login` dropped. Switching
 * or removing a remembered account isn't a sign-in, so those endpoints refuse the query. And a
 * direct authorization request gets the rule above.
 */
export function accountPickerGuard(enabled: boolean): BetterAuthPlugin[] {
  if (!enabled) return [];
  return [
    {
      id: "account-picker-guard",
      hooks: {
        before: [
          {
            matcher: (ctx) => ctx.path?.startsWith("/multi-session/") === true,
            handler: createAuthMiddleware(async (ctx) => {
              if ((ctx.body as Record<string, unknown> | undefined)?.oauth_query !== undefined) {
                throw new APIError("BAD_REQUEST", { error: "invalid_request" });
              }
            }),
          },
          {
            matcher: (ctx) => ctx.path === "/oauth2/authorize",
            handler: createAuthMiddleware(async (ctx) => {
              const query = freshSignInOverPicker((ctx.query ?? {}) as Record<string, unknown>);
              const body =
                ctx.method === "POST" && ctx.body && typeof ctx.body === "object"
                  ? freshSignInOverPicker(ctx.body as Record<string, unknown>)
                  : undefined;
              if (!query && !body) return;
              return { context: { ...(query ? { query } : {}), ...(body ? { body } : {}) } };
            }),
          },
        ],
      },
    },
  ];
}
