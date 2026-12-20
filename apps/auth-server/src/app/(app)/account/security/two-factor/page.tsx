import type { Metadata } from "next";
import { SecurityTwoFactorScreen } from "@/features/account-security";
import { ContinueSignIn, TwoFactorSettings } from "@/features/two-factor";
import { SECURITY_PAGES } from "@/shared/auth/account-pages";
import { signedOidcQuery } from "@/shared/auth/oidc-query";
import { requireSession, twoFactorRequiredFor } from "@/shared/auth/session";
import { getI18n } from "@/shared/i18n/server";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.twoFactorSettings.title };
}

// Blocks on the session check by design (see the (app) layout).
export const instant = false;

// Also where an app's sign-in sends someone who must set up two-factor (the OAuth plugin's
// postLogin page), with the app's signed query: once it's on, ContinueSignIn goes on with it.
export default async function AccountTwoFactorPage({
  searchParams,
}: PageProps<"/account/security/two-factor">) {
  const session = await requireSession(SECURITY_PAGES.twoFactor);
  const { t } = await getI18n();
  const oidcQuery = signedOidcQuery(await searchParams);
  const enabled = session.user.twoFactorEnabled ?? false;
  const required = await twoFactorRequiredFor(session.user);
  return (
    <SecurityTwoFactorScreen
      user={session.user}
      twoFactor={
        <>
          {oidcQuery && enabled ? (
            <ContinueSignIn oidcQuery={oidcQuery} t={t.twoFactorSettings} />
          ) : null}
          <TwoFactorSettings enabled={enabled} required={required} />
        </>
      }
    />
  );
}
