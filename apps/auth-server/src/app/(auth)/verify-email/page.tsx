import type { Metadata } from "next";
import { VerifyEmailFailedScreen, verifyEmailPageContext } from "@/features/signup";
import { getI18n } from "@/shared/i18n/server";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.verifyEmail.pageTitle };
}

// Redirects on success, so it's rendered per request.
export const instant = false;

export default async function VerifyEmailPage({ searchParams }: PageProps<"/verify-email">) {
  return <VerifyEmailFailedScreen {...(await verifyEmailPageContext(await searchParams))} />;
}
