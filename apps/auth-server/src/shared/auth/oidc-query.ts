// Carrying an OIDC authorization request through the auth pages.
//
// When a client sends someone to /api/auth/oauth2/authorize without a session, Better Auth
// redirects to the login page with the request's parameters plus a signature (`sig`, `exp`,
// `ba_iat`, `ba_param`). Two ways to get back into the flow:
//
// 1. Right away (sign-in, 2FA, consent): keep the signed query on the URL of every auth page.
//    The forms post it back (a hidden field) and the server actions pass it to Better Auth as
//    `oauth_query`, which continues the flow.
// 2. Later (after an email round trip, when the signature has expired): start a fresh
//    authorization request with the same parameters. The server checks the client, the
//    redirect URI, PKCE and scopes again from scratch, so nothing is trusted from the link.

import * as v from "valibot";
import { EmailSchema } from "@/shared/validation/fields";

export type SearchParamsInput =
  | URLSearchParams
  | string
  | Record<string, string | string[] | undefined>;

/** Parameters of an authorization request this server accepts (OAuth 2.1, OIDC Core). */
const AUTHORIZE_PARAMS = [
  "response_type",
  "client_id",
  "redirect_uri",
  "scope",
  "state",
  "nonce",
  "code_challenge",
  "code_challenge_method",
  "prompt",
  "max_age",
  "login_hint",
  "ui_locales",
  "acr_values",
  "resource",
  // Ours: the platform's id of an organization.
  "organization",
] as const;

export const AUTHORIZE_PATH = "/api/auth/oauth2/authorize";

function toParams(input: SearchParamsInput): URLSearchParams {
  if (input instanceof URLSearchParams) return input;
  if (typeof input === "string") return new URLSearchParams(input.replace(/^\?/, ""));
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(input)) {
    for (const item of Array.isArray(value) ? value : value === undefined ? [] : [value]) {
      params.append(key, item);
    }
  }
  return params;
}

/**
 * The signed authorization query Better Auth put on this page's URL, unchanged, to pass on to
 * the next auth page. Empty when the page wasn't reached from an authorization request.
 */
export function signedOidcQuery(input: SearchParamsInput): string {
  const params = toParams(input);
  return params.has("sig") && params.has("client_id") ? params.toString() : "";
}

/**
 * Put on a request that asked for a fresh sign-in, and kept in every query the plugin signs for
 * it (it keeps parameters it doesn't know): the earliest a session may have started to meet it,
 * in seconds. Once the plugin has dropped a `max_age` or `prompt=login` the active account met,
 * this still holds any other account to it (`requireFreshSession`), and a restart from such a
 * query asks for it again as a `max_age` (`authorizeUrlFrom`).
 */
export const FRESH_SIGN_IN = "nis_fresh";

/** The mark of a signed query: the earliest start a session may have, in seconds. */
export function freshSignInMark(oauthQuery: SearchParamsInput): number | undefined {
  const value = toParams(oauthQuery).get(FRESH_SIGN_IN);
  const earliest = value === null ? Number.NaN : Number(value);
  return Number.isFinite(earliest) ? earliest : undefined;
}

/**
 * A fresh authorization request with the same parameters, for resuming once the signed query
 * has expired. Undefined when there's no authorization request to resume.
 *
 * `freshSignIn`: the link that leads here also signs the user in (email confirmation, magic
 * link), so the app's demand for a fresh login is met by it. Drop `prompt=login` and `max_age`
 * as Better Auth does after a password sign-in, or the user would be sent to log in again, and
 * `create`, which would send them back to sign up. `withoutPrompts` drops others.
 */
export function authorizeUrlFrom(
  input: SearchParamsInput,
  options: { freshSignIn?: boolean; withoutPrompts?: readonly string[] } = {},
): string | undefined {
  const params = toParams(input);
  if (!params.get("client_id") || !params.get("response_type")) return undefined;
  const fresh = new URLSearchParams();
  for (const key of AUTHORIZE_PARAMS) {
    for (const value of params.getAll(key)) fresh.append(key, value);
  }
  const dropped = new Set(options.withoutPrompts ?? []);
  const earliest = options.freshSignIn ? undefined : freshSignInMark(params);
  if (earliest !== undefined) {
    const maxAge = Math.max(0, Math.floor(Date.now() / 1000) - earliest);
    const asked = fresh.has("max_age") ? Number(fresh.get("max_age")) : Number.NaN;
    fresh.set(
      "max_age",
      String(Number.isInteger(asked) && asked >= 0 ? Math.min(asked, maxAge) : maxAge),
    );
  }
  if (options.freshSignIn) {
    fresh.delete("max_age");
    dropped.add("login");
    dropped.add("create");
  }
  if (dropped.size > 0 && fresh.has("prompt")) {
    const prompt = (fresh.get("prompt") ?? "")
      .split(" ")
      .filter((value) => value !== "" && !dropped.has(value));
    if (prompt.length > 0) fresh.set("prompt", prompt.join(" "));
    else fresh.delete("prompt");
  }
  return `${AUTHORIZE_PATH}?${fresh.toString()}`;
}

/** The prompt values of a signed authorization query. */
export function promptsOf(oidcQuery: string): Set<string> {
  return new Set((new URLSearchParams(oidcQuery).get("prompt") ?? "").split(" ").filter(Boolean));
}

/** The address an app's sign-in names (`login_hint`, OIDC Core 3.1.2.1), when it's one. */
export function loginHintOf(oidcQuery: string): string | undefined {
  const parsed = v.safeParse(EmailSchema, new URLSearchParams(oidcQuery).get("login_hint") ?? "");
  return parsed.success ? parsed.output : undefined;
}
