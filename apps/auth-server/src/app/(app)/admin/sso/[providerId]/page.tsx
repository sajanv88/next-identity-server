import type { Metadata } from "next";
import { notFound } from "next/navigation";
import * as v from "valibot";
import { SsoProviderScreen } from "@/features/sso-admin";
import { requireAdmin } from "@/shared/auth/session";

export const metadata: Metadata = { title: "Single sign-on" };

// Blocks on the session check by design (see the (app) layout).
export const instant = false;

const ProviderIdParam = v.pipe(v.string(), v.regex(/^[a-z0-9][a-z0-9-]{0,62}$/));

export default async function SsoProviderPage({ params }: PageProps<"/admin/sso/[providerId]">) {
  const { providerId } = await params;
  await requireAdmin(`/admin/sso/${providerId}`);
  const parsed = v.safeParse(ProviderIdParam, providerId);
  if (!parsed.success) notFound();
  return <SsoProviderScreen providerId={parsed.output} />;
}
