import type { Metadata } from "next";
import { TrustedOriginsScreen } from "@/features/trusted-origins";
import { requireAdmin } from "@/shared/auth/session";

export const metadata: Metadata = { title: "Trusted origins" };

// Blocks on the session check by design (see the (app) layout).
export const instant = false;

export default async function TrustedOriginsPage() {
  await requireAdmin("/admin/origins");
  return <TrustedOriginsScreen />;
}
