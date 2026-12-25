import type { ActivityEventType } from "@repo/db";
import type { Route } from "next";

export const ACTIVITY_PATH = "/admin/activity";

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

/** The activity screen with a filter and a page; no filter and page 1 is the screen's own. */
export function activityHref(link: ActivityLink): Route {
  const query = new URLSearchParams();
  for (const key of ["type", "user", "email", "app", "outcome", "from", "to"] as const) {
    const value = link[key];
    if (value) query.set(key, value);
  }
  if (link.page && link.page > 1) query.set("page", String(link.page));
  const text = query.toString();
  return (text ? `${ACTIVITY_PATH}?${text}` : ACTIVITY_PATH) as Route;
}
