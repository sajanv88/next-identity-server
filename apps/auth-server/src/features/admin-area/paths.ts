import type { Route } from "next";

/** The admin area's screens, in the order the sidebar and the overview show them. */
export const ADMIN_PAGES = {
  overview: "/admin",
  users: "/admin/users",
  organizations: "/admin/organizations",
  requests: "/admin/requests",
  activity: "/admin/activity",
  clients: "/admin/clients",
  origins: "/admin/origins",
  webhooks: "/admin/webhooks",
  sso: "/admin/sso",
  languages: "/admin/languages",
} as const satisfies Record<string, Route>;

export type AdminPage = keyof typeof ADMIN_PAGES;

/** The cookie nuvui's sidebar remembers whether it's expanded in: `true` or `false`, nothing else. */
export const ADMIN_SIDEBAR_COOKIE = "admin-sidebar";
