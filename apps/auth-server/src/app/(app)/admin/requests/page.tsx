import type { Metadata } from "next";
import { REQUESTS_PATH, RequestsScreen } from "@/features/user-admin";
import { requireAdmin } from "@/shared/auth/session";

export const metadata: Metadata = { title: "Requests" };

// Blocks on the session check by design (see the (app) layout).
export const instant = false;

export default async function RequestsPage({ searchParams }: PageProps<"/admin/requests">) {
  await requireAdmin(REQUESTS_PATH);
  const { page, view } = await searchParams;
  return <RequestsScreen page={page} view={view} />;
}
