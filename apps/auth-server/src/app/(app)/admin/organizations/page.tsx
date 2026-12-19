import type { Metadata } from "next";
import { ORGANIZATIONS_PATH, OrganizationsScreen } from "@/features/organization-admin";
import { requireAdmin } from "@/shared/auth/session";

export const metadata: Metadata = { title: "Organizations" };

// Blocks on the session check by design (see the (app) layout).
export const instant = false;

export default async function OrganizationsPage({
  searchParams,
}: PageProps<"/admin/organizations">) {
  await requireAdmin(ORGANIZATIONS_PATH);
  return <OrganizationsScreen page={(await searchParams).page} />;
}
