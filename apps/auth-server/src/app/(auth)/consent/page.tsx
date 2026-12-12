import type { Metadata } from "next";
import { ConsentScreen, consentPageContext } from "@/features/oidc-consent";
import { getI18n } from "@/shared/i18n/server";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.consent.pageTitle };
}

// Reads the session and the signed query: blocks on them, by design.
export const instant = false;

export default async function ConsentPage({ searchParams }: PageProps<"/consent">) {
  return <ConsentScreen {...(await consentPageContext(await searchParams))} />;
}
