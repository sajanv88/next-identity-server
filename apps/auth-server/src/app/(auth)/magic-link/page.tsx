import type { Metadata } from "next";
import { MagicLinkScreen, magicLinkPageContext } from "@/features/magic-link";
import { getI18n } from "@/shared/i18n/server";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.magicLink.pageTitle };
}

// Reads the session to send signed-in visitors on: blocks on it, by design.
export const instant = false;

export default async function MagicLinkPage({ searchParams }: PageProps<"/magic-link">) {
  return <MagicLinkScreen {...(await magicLinkPageContext(await searchParams))} />;
}
