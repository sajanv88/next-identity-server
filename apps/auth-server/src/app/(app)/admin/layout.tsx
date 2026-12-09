import { countPendingManagementRequests, db } from "@repo/db";
import { cookies, headers } from "next/headers";
import type { ReactNode } from "react";
import { ADMIN_SIDEBAR_COOKIE, AdminShell } from "@/features/admin-area";
import { managementApiEnabled } from "@/features/user-admin";
import { requireAdmin } from "@/shared/auth/session";

// Blocks on the session check by design (see the (app) layout).
export const instant = false;

// The admin area: its sidebar beside every admin screen. Anyone but an admin gets a 404 here,
// and every page and action still checks for itself, because a layout isn't re-run on every
// navigation. The count of requests waiting is as of this render; the screen itself is current.
export default async function AdminLayout({ children }: { children: ReactNode }) {
  await requireAdmin((await headers()).get("x-pathname") ?? "/admin");
  const requestsWaiting = managementApiEnabled()
    ? await countPendingManagementRequests(db)
    : undefined;
  const sidebar = (await cookies()).get(ADMIN_SIDEBAR_COOKIE)?.value;
  return (
    <AdminShell requestsWaiting={requestsWaiting} defaultOpen={sidebar !== "false"}>
      {children}
    </AdminShell>
  );
}
