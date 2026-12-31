import type { Metadata } from "next";
import { AccountDeletedScreen } from "@/features/account-security";
import { getI18n } from "@/shared/i18n/server";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.accountDeleted.pageTitle, robots: { index: false } };
}

// In the visitor's language, read from the request.
export const instant = false;

export default function AccountDeletedPage() {
  return <AccountDeletedScreen />;
}
