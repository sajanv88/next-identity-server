import { AdminOverviewSkeleton } from "@/features/admin-area";

// In a route group of its own, so it covers the overview and not the screens under /admin.
export default function Loading() {
  return <AdminOverviewSkeleton />;
}
