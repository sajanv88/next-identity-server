import type { Metadata } from "next";
import { SsoSignInScreen, ssoSignInPageContext } from "@/features/sso-sign-in";

export const metadata: Metadata = { title: "Sign in with single sign-on" };

// Reads the session to send signed-in visitors on: blocks on it, by design.
export const instant = false;

export default async function SsoSignInPage({ searchParams }: PageProps<"/login/sso">) {
  return <SsoSignInScreen {...(await ssoSignInPageContext(await searchParams))} />;
}
