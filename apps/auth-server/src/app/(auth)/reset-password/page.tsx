import type { Metadata } from "next";
import { ResetPasswordScreen, resetPasswordPageContext } from "@/features/password-reset";
import { getI18n } from "@/shared/i18n/server";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.resetPassword.pageTitle };
}

// Reads the query (returnTo, the OIDC request, the emailed token): rendered per request.
export const instant = false;

export default async function ResetPasswordPage({ searchParams }: PageProps<"/reset-password">) {
  return <ResetPasswordScreen {...resetPasswordPageContext(await searchParams)} />;
}
