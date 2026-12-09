import type { Metadata } from "next";
import { AdminOverview } from "@/features/admin-area";
import { requireAdmin } from "@/shared/auth/session";

export const metadata: Metadata = { title: "Admin" };

// Blocks on the session check by design (see the (app) layout).
export const instant = false;

export default async function AdminOverviewPage() {
  await requireAdmin("/admin");
  return <AdminOverview />;
}
