import type { Metadata } from "next";
import { LoginScreen, loginPageContext } from "@/features/login";
import { SocialSignIn, socialSignInPageContext } from "@/features/social-sign-in";
import { companySignInChoice, companySignInRedirect } from "@/features/sso-sign-in";

export const metadata: Metadata = { title: "Sign in" };

// Reads the session to send signed-in visitors on: blocks on it, by design.
export const instant = false;

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const { query: shown, social } = socialSignInPageContext(await searchParams);
  const { query, passwordChosen } = companySignInChoice(shown);
  const context = await loginPageContext(query);
  // An app that names someone at a company with a provider: straight to the company's sign-in,
  // unless a sign-in that went wrong has something to say first, or they chose their password.
  if (!social?.problem && !passwordChosen) await companySignInRedirect(context.oidcQuery);
  return <LoginScreen {...context} social={social ? <SocialSignIn {...social} /> : null} />;
}
