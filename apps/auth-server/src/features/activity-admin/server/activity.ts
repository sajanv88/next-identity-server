import "server-only";
import {
  type ActivityFilter,
  countActivity,
  db,
  getUserDetail,
  getUserSecurityByEmail,
  listActivity,
} from "@repo/db";
import type { Route } from "next";
import { requireAdmin } from "@/shared/auth/session";
import { type PageWindow, pageOffset, pageWindow } from "@/shared/validation/paging";
import { ACTIVITY_PATH } from "../paths";
import { ACTIVITY_PER_PAGE, type ActivityQuery, RECENT_ACTIVITY } from "../schemas/activity";
import type { ActivityItem } from "../types";
import { toActivityItem } from "./words";

const DAY_MS = 24 * 60 * 60 * 1000;

const day = (date: Date | undefined) => date?.toISOString().slice(0, 10);

export type ActivityPage = PageWindow & {
  items: ActivityItem[];
  /** The filter as the form shows it. */
  shown: {
    type: ActivityQuery["type"];
    email: string;
    app: string;
    outcome: ActivityQuery["outcome"];
    from: string;
    to: string;
  };
  filtered: boolean;
};

/** /admin/activity: the events the query asks for, newest first. Checks the admin itself. */
export async function activityForAdmin(query: ActivityQuery, page: number): Promise<ActivityPage> {
  await requireAdmin(ACTIVITY_PATH);
  // The person: by id from a link (a deleted account's events included), else by the email
  // typed. An address with no account matches nothing.
  const person = query.user ? await getUserDetail(db, query.user) : undefined;
  const typed =
    !query.user && query.email ? await getUserSecurityByEmail(db, query.email) : undefined;
  const userId = query.user ?? typed?.id;
  const shown = {
    type: query.type,
    email: person?.email ?? query.email ?? "",
    app: query.app ?? "",
    outcome: query.outcome,
    from: day(query.from) ?? "",
    to: day(query.to) ?? "",
  };
  const filtered = Boolean(query.user) || Object.values(shown).some(Boolean);
  if (query.email && !userId) {
    return { ...pageWindow(1, 0, ACTIVITY_PER_PAGE), items: [], shown, filtered };
  }
  const filter: ActivityFilter = {
    types: query.type ? [query.type] : undefined,
    userId,
    clientId: query.app,
    outcome: query.outcome,
    from: query.from,
    to: query.to ? new Date(query.to.getTime() + DAY_MS) : undefined,
  };
  const window = pageWindow(page, await countActivity(db, filter), ACTIVITY_PER_PAGE);
  const rows = await listActivity(db, filter, {
    limit: ACTIVITY_PER_PAGE,
    offset: pageOffset(window),
  });
  return { ...window, items: rows.map(toActivityItem), shown, filtered };
}

/** The latest events about a person or an app, for its admin page at `returnTo`. */
export async function recentActivityForAdmin(
  of: { userId: string } | { clientId: string },
  returnTo: Route,
): Promise<ActivityItem[]> {
  await requireAdmin(returnTo);
  const rows = await listActivity(db, of, { limit: RECENT_ACTIVITY });
  return rows.map(toActivityItem);
}
