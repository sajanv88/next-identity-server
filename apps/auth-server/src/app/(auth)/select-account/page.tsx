import type { Metadata } from "next";
import { SelectAccountScreen, selectAccountPageContext } from "@/features/account-picker";
import { getI18n } from "@/shared/i18n/server";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.selectAccount.pageTitle };
}

// Reads the session and the signed query: blocks on them, by design.
export const instant = false;

export default async function SelectAccountPage({ searchParams }: PageProps<"/select-account">) {
  return <SelectAccountScreen {...(await selectAccountPageContext(await searchParams))} />;
}
