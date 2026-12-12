import type { Metadata } from "next";
import { TwoFactorScreen, twoFactorPageContext } from "@/features/two-factor";
import { getI18n } from "@/shared/i18n/server";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.twoFactor.pageTitle };
}

// Reads the session to send signed-in visitors on: blocks on it, by design.
export const instant = false;

export default async function TwoFactorPage({ searchParams }: PageProps<"/two-factor">) {
  return <TwoFactorScreen {...(await twoFactorPageContext(await searchParams))} />;
}
