import { getI18n } from "@/shared/i18n/server";
import type { SocialSignInContext } from "../../types";
import { SocialSignInForm } from "./social-sign-in";

/** The provider buttons, above the login and sign-up forms, in the page's language. */
export async function SocialSignIn(context: SocialSignInContext) {
  const { t } = await getI18n();
  return <SocialSignInForm {...context} t={t.socialSignIn} />;
}
