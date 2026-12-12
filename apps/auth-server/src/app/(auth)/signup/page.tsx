import type { Metadata } from "next";
import { SignUpScreen, signUpPageContext } from "@/features/signup";
import { SocialSignIn, socialSignInPageContext } from "@/features/social-sign-in";
import { getI18n } from "@/shared/i18n/server";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.signUp.pageTitle };
}

// Reads the session to send signed-in visitors on: blocks on it, by design.
export const instant = false;

export default async function SignUpPage({ searchParams }: PageProps<"/signup">) {
  const { query, social } = socialSignInPageContext(await searchParams);
  return (
    <SignUpScreen
      {...(await signUpPageContext(query))}
      social={social ? <SocialSignIn {...social} /> : null}
    />
  );
}
