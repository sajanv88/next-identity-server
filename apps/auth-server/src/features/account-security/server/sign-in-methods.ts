import "server-only";
import { db, findSsoProviderForEmail, getSignInMethods } from "@repo/db";
import { cache } from "react";
import { SECURITY_PAGES, type SecurityPage } from "@/shared/auth/account-pages";
import { requireSession } from "@/shared/auth/session";
import { socialProviderName } from "@/shared/auth/social-providers";
import { env } from "@/shared/config/env";

/**
 * How the signed-in user signs in: whether they have a password, the providers' names, and
 * their passkeys. Passkeys are offered unless they're off, or the person's company requires
 * single sign-on, which refuses a passkey's sign-in.
 * Once per request: the header and the page both ask. `page` is the security page asking, so
 * the session check comes back to it (and lets someone setting up two-factor stay there).
 */
export const signInMethodsForAccount = cache(async function signInMethodsForAccount(
  page: SecurityPage,
): Promise<{
  hasPassword: boolean;
  providers: string[];
  passkeys: number;
  passkeysOffered: boolean;
}> {
  const session = await requireSession(SECURITY_PAGES[page]);
  const [methods, company] = await Promise.all([
    getSignInMethods(db, session.user.id),
    findSsoProviderForEmail(db, session.user.email),
  ]);
  const companyOnly = company?.enforced === true && session.user.role !== "admin";
  return {
    hasPassword: methods.hasPassword,
    providers: methods.providers.map((id) => socialProviderName(id, env().social)),
    passkeys: methods.passkeys,
    passkeysOffered: env().passkeys !== undefined && !companyOnly,
  };
});
