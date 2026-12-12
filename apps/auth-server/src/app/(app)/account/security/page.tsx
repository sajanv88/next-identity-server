import type { Metadata } from "next";
import { SecurityPasswordScreen } from "@/features/account-security";
import { SECURITY_PAGES } from "@/shared/auth/account-pages";
import { requireSession } from "@/shared/auth/session";
import { getI18n } from "@/shared/i18n/server";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.profile.pageTitle };
}

// Blocks on the session check by design (see the (app) layout).
export const instant = false;

export default async function AccountSecurityPage() {
  const session = await requireSession(SECURITY_PAGES.password);
  return <SecurityPasswordScreen user={session.user} />;
}
