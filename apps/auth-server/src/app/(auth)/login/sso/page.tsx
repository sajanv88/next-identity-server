import type { Metadata } from "next";
import { SsoSignInScreen, ssoSignInPageContext } from "@/features/sso-sign-in";
import { getI18n } from "@/shared/i18n/server";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.ssoSignIn.pageTitle };
}

// Reads the session to send signed-in visitors on: blocks on it, by design.
export const instant = false;

export default async function SsoSignInPage({ searchParams }: PageProps<"/login/sso">) {
  return <SsoSignInScreen {...(await ssoSignInPageContext(await searchParams))} />;
}
