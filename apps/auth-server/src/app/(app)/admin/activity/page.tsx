import type { Metadata } from "next";
import { ACTIVITY_PATH, ActivityScreen } from "@/features/activity-admin";
import { requireAdmin } from "@/shared/auth/session";

export const metadata: Metadata = { title: "Activity" };

// Blocks on the session check by design (see the (app) layout).
export const instant = false;

export default async function ActivityPage({ searchParams }: PageProps<"/admin/activity">) {
  await requireAdmin(ACTIVITY_PATH);
  return <ActivityScreen searchParams={await searchParams} />;
}
