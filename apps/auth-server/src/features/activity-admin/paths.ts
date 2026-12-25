import type { ActivityEventType } from "@repo/db";
import type { Route } from "next";

export const ACTIVITY_PATH = "/admin/activity";

export const ACTIVITY_EXPORT_PATH = "/admin/activity/export";

export type ActivityLink = {
  type?: ActivityEventType | undefined;
  user?: string | undefined;
  email?: string | undefined;
  app?: string | undefined;
  outcome?: "ok" | "refused" | undefined;
  /** Days as a date input writes them. */
  from?: string | undefined;
  to?: string | undefined;
  page?: number | undefined;
};

function query(link: ActivityLink): string {
  const params = new URLSearchParams();
  for (const key of ["type", "user", "email", "app", "outcome", "from", "to"] as const) {
    const value = link[key];
    if (value) params.set(key, value);
  }
  if (link.page && link.page > 1) params.set("page", String(link.page));
  const text = params.toString();
  return text ? `?${text}` : "";
}

export function activityHref(link: ActivityLink): Route {
  return `${ACTIVITY_PATH}${query(link)}` as Route;
}

/** Every page of what a filter shows, not only one. */
export function activityExportHref(link: Omit<ActivityLink, "page">): string {
  return `${ACTIVITY_EXPORT_PATH}${query(link)}`;
}
