import { getI18n } from "@/shared/i18n/server";
import type { OrganizationSignInContext } from "../../types";
import { OrganizationSignInForm } from "./organization-sign-in-form";

export async function OrganizationSignIn({ signIn, ...context }: OrganizationSignInContext) {
  if (!signIn) return null;
  const { t } = await getI18n();
  return <OrganizationSignInForm {...context} t={t.organizationSignIn} />;
}
