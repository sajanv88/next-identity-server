import type { Metadata } from "next";
import { SSO_PATH, SsoProvidersScreen } from "@/features/sso-admin";
import { requireAdmin } from "@/shared/auth/session";

export const metadata: Metadata = { title: "Single sign-on" };

// Blocks on the session check by design (see the (app) layout).
export const instant = false;

export default async function SsoProvidersPage() {
  await requireAdmin(SSO_PATH);
  return <SsoProvidersScreen />;
}
