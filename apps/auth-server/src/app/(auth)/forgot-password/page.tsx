import type { Metadata } from "next";
import { ForgotPasswordScreen, forgotPasswordPageContext } from "@/features/password-reset";
import { getI18n } from "@/shared/i18n/server";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.forgotPassword.pageTitle };
}

// Reads the query (returnTo, the OIDC request, the emailed token): rendered per request.
export const instant = false;

export default async function ForgotPasswordPage({ searchParams }: PageProps<"/forgot-password">) {
  return <ForgotPasswordScreen {...forgotPasswordPageContext(await searchParams)} />;
}
