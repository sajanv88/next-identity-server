import type { GenericEndpointContext } from "@better-auth/core";
import { tryGetCurrentAuthEndpointContext } from "@better-auth/core/context";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { AUTH_PAGES } from "./auth-pages";
import { REMEMBERED_ACCOUNT_COOKIE_MARK } from "./constants";

type Parameters = Record<string, unknown>;

/**
 * Put on a request that asked for a fresh sign-in, and kept in every query the plugin signs for
 * it (it keeps parameters it doesn't know): the earliest a session may have started to meet it,
 * in seconds. Once the plugin has dropped a `max_age` or `prompt=login` the active account met,
 * this still holds any other account to it (`requireFreshSession`).
 */
export const FRESH_SIGN_IN = "nis_fresh";

function promptsIn(parameters: Parameters): string[] {
  return typeof parameters.prompt === "string" ? parameters.prompt.split(" ") : [];
}

/** The earliest start a session may have for this request, or undefined if any will do. */
function earliestSessionStart(parameters: Parameters, now: number): number | undefined {
  const seconds = Math.floor(now / 1000);
  if (promptsIn(parameters).includes("login")) return seconds;
  const maxAge = Number(parameters.max_age);
  if (parameters.max_age !== undefined && Number.isInteger(maxAge) && maxAge >= 0) {
    return seconds - maxAge;
  }
  return undefined;
}

/**
 * The rules for a request as it reaches the plugin: a mark of its own is never taken from the
 * request, it's worked out from `prompt=login` and `max_age`; and a request that asks for a fresh
 * sign-in gets the login page instead of the picker, since signing in is the choice of account
 * then (the plugin checks `max_age` against the active session and drops it before the picker).
 * Undefined when nothing changes.
 */
export function freshSignInRules<T extends Parameters>(
  parameters: T,
  now = Date.now(),
): T | undefined {
  const { [FRESH_SIGN_IN]: claimed, ...rest } = parameters;
  const earliest = earliestSessionStart(rest, now);
  if (earliest === undefined) return claimed === undefined ? undefined : (rest as T);
  const marked = { ...rest, [FRESH_SIGN_IN]: String(earliest) } as unknown as T;
  const prompts = promptsIn(rest);
  if (!prompts.includes("select_account")) return marked;
  const kept = prompts.filter((value) => value && value !== "select_account" && value !== "login");
  return { ...marked, prompt: ["login", ...kept].join(" ") };
}

/** The mark of a signed query: the earliest start a session may have, in seconds. */
function freshSignInMark(oauthQuery: string): number | undefined {
  const value = new URLSearchParams(oauthQuery).get(FRESH_SIGN_IN);
  const earliest = value === null ? Number.NaN : Number(value);
  return Number.isFinite(earliest) ? earliest : undefined;
}

/** Whether a signed query is for a request that asked for a fresh sign-in. */
export function freshSignInAsked(oauthQuery: string): boolean {
  return freshSignInMark(oauthQuery) !== undefined;
}

/** What a request says about showing the picker unasked. */
type PickerHints = { fresh: boolean; silent: boolean; loginHint: string | undefined };

// By the request's headers, which the plugin hands `shouldRedirect`: by then it has dropped a
// `max_age` the session met, so what the request asked is read before, here.
const hintsByRequest = new WeakMap<Headers, PickerHints>();

function rememberHints(ctx: GenericEndpointContext, parameters: Parameters) {
  const headers = ctx.request?.headers ?? ctx.headers;
  if (!headers) return;
  const prompts = typeof parameters.prompt === "string" ? parameters.prompt.split(" ") : [];
  const hint = typeof parameters.login_hint === "string" ? parameters.login_hint : undefined;
  hintsByRequest.set(headers, {
    fresh: parameters[FRESH_SIGN_IN] !== undefined,
    silent: prompts.includes("none"),
    loginHint: hint?.trim().toLowerCase() || undefined,
  });
}

/** The people whose sessions this request's browser remembers, active ones only. */
async function rememberedUsers(
  ctx: GenericEndpointContext,
): Promise<{ id: string; email: string }[]> {
  const cookie = ctx.headers?.get("cookie") ?? "";
  const names = cookie
    .split(";")
    .map((pair) => pair.split("=", 1)[0]?.trim() ?? "")
    .filter((name) => name.includes(REMEMBERED_ACCOUNT_COOKIE_MARK));
  const tokens: string[] = [];
  for (const name of names) {
    const token = await ctx.getSignedCookie(name, ctx.context.secret);
    if (typeof token === "string") tokens.push(token);
  }
  if (tokens.length === 0) return [];
  const sessions = await ctx.context.internalAdapter.findSessions(tokens, {
    onlyActiveSessions: true,
  });
  const now = Date.now();
  const users = new Map<string, string>();
  for (const found of sessions) {
    if (found && new Date(found.session.expiresAt).getTime() > now) {
      users.set(found.user.id, found.user.email.toLowerCase());
    }
  }
  return [...users].map(([id, email]) => ({ id, email }));
}

/**
 * Whether an app's sign-in shows the picker without asking, as Google's and Microsoft's do: when
 * the browser remembers more than one person. Not for a silent request (`prompt=none` keeps the
 * active account), nor one that asks for a fresh sign-in (another account's session wouldn't be
 * fresh), nor one whose `login_hint` names the active person or nobody remembered. A hint naming
 * another remembered person shows it, so the choice stays theirs.
 */
async function showPickerUnasked({
  headers,
  user,
}: {
  headers: Headers;
  user: { id: string; email: string };
}): Promise<boolean> {
  const hints = hintsByRequest.get(headers);
  const ctx = tryGetCurrentAuthEndpointContext() as GenericEndpointContext | undefined;
  if (!hints || !ctx || hints.fresh || hints.silent) return false;
  const others = (await rememberedUsers(ctx)).filter((person) => person.id !== user.id);
  if (others.length === 0) return false;
  if (!hints.loginHint) return true;
  return others.some((person) => person.email === hints.loginHint);
}

/**
 * The OAuth plugin's account picker, only with ACCOUNT_PICKER. Without it the plugin refuses
 * `prompt=select_account`. An app that asks gets it; so does one whose sign-in may be meant for
 * another of the browser's accounts (`showPickerUnasked`).
 */
export function selectAccountOptions(enabled: boolean) {
  return enabled
    ? { selectAccount: { page: AUTH_PAGES.selectAccount, shouldRedirect: showPickerUnasked } }
    : {};
}

type ResolveInput = { requestUri: string; clientId: string; ctx: GenericEndpointContext };

/** A pushed request's parameters, under the same rules as a direct one. */
export function pickerSafeResolver(
  resolve: (input: ResolveInput) => Promise<Record<string, string> | null>,
  enabled: boolean,
): (input: ResolveInput) => Promise<Record<string, string> | null> {
  if (!enabled) return resolve;
  return async (input) => {
    const pushed = await resolve(input);
    if (!pushed) return null;
    const parameters = freshSignInRules(pushed) ?? pushed;
    rememberHints(input.ctx, parameters);
    return parameters;
  };
}

const AUTHORIZE = "/oauth2/authorize";

/**
 * Consent and the plugin's continue go on with a signed query and whichever session is active
 * now, which another account may be since the query was signed (a switch in the top bar). For a
 * request that asked for a fresh sign-in, that session must have started late enough.
 */
async function requireFreshSession(ctx: GenericEndpointContext) {
  const query = (ctx.body as Parameters | undefined)?.oauth_query;
  const earliest = typeof query === "string" ? freshSignInMark(query) : undefined;
  if (earliest === undefined) return;
  const cookie = ctx.context.authCookies.sessionToken.name;
  const token = await ctx.getSignedCookie(cookie, ctx.context.secret);
  const found = token ? await ctx.context.internalAdapter.findSession(token) : null;
  if (found && new Date(found.session.createdAt).getTime() < earliest * 1000) {
    throw new APIError("FORBIDDEN", {
      error: "login_required",
      error_description: "this request needs a session started more recently",
    });
  }
}

/**
 * Before the OAuth plugin, which records any signed `oauth_query` it sees and, once a response
 * sets a session cookie, goes on with that request as a sign-in, `prompt=login` dropped. Switching
 * or removing a remembered account isn't a sign-in, so those endpoints refuse the query. And a
 * direct authorization request gets the rules above.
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
              if ((ctx.body as Parameters | undefined)?.oauth_query !== undefined) {
                throw new APIError("BAD_REQUEST", { error: "invalid_request" });
              }
            }),
          },
          {
            matcher: (ctx) => ctx.path === "/oauth2/consent" || ctx.path === "/oauth2/continue",
            handler: createAuthMiddleware(async (ctx) => requireFreshSession(ctx)),
          },
          {
            matcher: (ctx) => ctx.path === "/oauth2/authorize",
            handler: createAuthMiddleware(async (ctx) => {
              const posted =
                ctx.method === "POST" && ctx.body && typeof ctx.body === "object"
                  ? (ctx.body as Parameters)
                  : undefined;
              const original = posted ?? ((ctx.query ?? {}) as Parameters);
              // The plugin runs authorize again after a sign-in or a choice, from its signed
              // query: that keeps its mark. A request from a browser is worked out afresh.
              const direct = !ctx.request || new URL(ctx.request.url).pathname.endsWith(AUTHORIZE);
              const changed = direct ? freshSignInRules(original) : undefined;
              rememberHints(ctx, changed ?? original);
              if (!changed) return;
              return { context: posted ? { body: changed } : { query: changed } };
            }),
          },
        ],
      },
    },
  ];
}
