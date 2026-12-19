import "server-only";
import { db, findSsoProviderForEmail, organizationForSignIn } from "@repo/db";
import * as v from "valibot";
import { AUTH_PAGES, authPageHref } from "@/shared/auth/auth-pages";
import {
  authorizeUrlFrom,
  type SearchParamsInput,
  signedOidcQuery,
} from "@/shared/auth/oidc-query";
import { safeReturnPath } from "@/shared/auth/return-path";
import { getSession, redirectToSafePath } from "@/shared/auth/session";
import { env } from "@/shared/config/env";
import { EmailSchema } from "@/shared/validation/fields";
import type { OrganizationSignInContext, SsoSignInContext } from "../types";
import { ssoProblem } from "./problems";

type SearchParams = Record<string, string | string[] | undefined>;

/**
 * On /login's query when someone chose their password on /login/sso, so the app's hint doesn't
 * send them back to their company. Taken off before the signed query, which wouldn't verify with it.
 */
const PASSWORD_CHOSEN = ["sso", "skip"] as const;

export function companySignInChoice(searchParams: SearchParams): {
  query: SearchParams;
  passwordChosen: boolean;
} {
  const { [PASSWORD_CHOSEN[0]]: choice, ...query } = searchParams;
  return { query, passwordChosen: choice === PASSWORD_CHOSEN[1] };
}

/** The address an app's sign-in names (`login_hint`, OIDC Core 3.1.2.1), when it's one. */
export function loginHintOf(oidcQuery: string): string | undefined {
  const parsed = v.safeParse(EmailSchema, new URLSearchParams(oidcQuery).get("login_hint") ?? "");
  return parsed.success ? parsed.output : undefined;
}

/** The app's `organization` hint: the platform's id of an organization. */
export function organizationHintOf(oidcQuery: string): string | undefined {
  const parsed = v.safeParse(
    v.pipe(v.string(), v.uuid()),
    new URLSearchParams(oidcQuery).get("organization") ?? "",
  );
  return parsed.success ? parsed.output.toLowerCase() : undefined;
}

export async function organizationSignInContext(
  oidcQuery: string,
): Promise<OrganizationSignInContext | undefined> {
  const id = organizationHintOf(oidcQuery);
  const organization = id ? await organizationForSignIn(db, id) : undefined;
  if (!organization) return undefined;
  return { name: organization.name, oidcQuery, signIn: organization.provider !== undefined };
}

/**
 * An app's sign-in that names someone at a company with a provider goes to the company's
 * sign-in at once (/login/sso/start), or, with Turnstile on (which a redirect can't pass), to
 * /login/sso with their email filled in. Choosing a password is honoured only where the
 * company doesn't require its sign-in.
 */
export function companySignInPath(
  oidcQuery: string,
  provider: { enforced: boolean } | undefined,
  { passwordChosen, turnstile }: { passwordChosen: boolean; turnstile: boolean },
): string | undefined {
  if (!provider || (passwordChosen && !provider.enforced)) return undefined;
  return `${AUTH_PAGES.sso}${turnstile ? "" : "/start"}?${oidcQuery}`;
}

export async function companySignInRedirect(
  oidcQuery: string,
  { passwordChosen }: { passwordChosen: boolean },
): Promise<void> {
  const hint = loginHintOf(oidcQuery);
  const provider = hint ? await findSsoProviderForEmail(db, hint) : undefined;
  const path = companySignInPath(oidcQuery, provider, {
    passwordChosen,
    turnstile: env().turnstile !== undefined,
  });
  if (path) redirectToSafePath(path);
}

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
  const hint = loginHintOf(oidcQuery);
  const enforced = hint ? (await findSsoProviderForEmail(db, hint))?.enforced === true : false;
  return {
    oidcQuery,
    returnTo,
    loginHref: enforced
      ? undefined
      : authPageHref("login", hint ? `${carry}&${PASSWORD_CHOSEN.join("=")}` : carry),
    email: hint ?? "",
    problem: typeof error === "string" ? ssoProblem(error) : undefined,
  };
}
