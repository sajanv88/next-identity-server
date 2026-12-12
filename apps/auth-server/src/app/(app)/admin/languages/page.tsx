import type { Metadata } from "next";
import { LanguagesScreen } from "@/features/locale-admin";
import { requireAdmin } from "@/shared/auth/session";

export const metadata: Metadata = { title: "Languages" };

// Blocks on the session check by design (see the (app) layout).
export const instant = false;

export default async function LanguagesPage() {
  await requireAdmin("/admin/languages");
  return <LanguagesScreen />;
}
