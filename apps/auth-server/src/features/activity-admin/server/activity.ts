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
import {
  ACTIVITY_EXPORT_LIMIT,
  ACTIVITY_PER_PAGE,
  type ActivityQuery,
  RECENT_ACTIVITY,
} from "../schemas/activity";
import type { ActivityItem } from "../types";
import { activitySheet } from "./activity-sheet";
import { toActivityItem } from "./words";

const DAY_MS = 24 * 60 * 60 * 1000;

const day = (date: Date | undefined) => date?.toISOString().slice(0, 10);

export type ActivityPage = PageWindow & {
  items: ActivityItem[];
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

type Resolved = { shown: ActivityPage["shown"]; filtered: boolean; filter?: ActivityFilter };

/**
 * The query as a filter. The person: by id from a link (a deleted account's events included),
 * else by the email typed. An address with no account matches nothing (no `filter`).
 */
async function resolve(query: ActivityQuery): Promise<Resolved> {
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
  if (query.email && !userId) return { shown, filtered };
  return {
    shown,
    filtered,
    filter: {
      types: query.type ? [query.type] : undefined,
      userId,
      clientId: query.app,
      outcome: query.outcome,
      from: query.from,
      to: query.to ? new Date(query.to.getTime() + DAY_MS) : undefined,
    },
  };
}

export async function activityForAdmin(query: ActivityQuery, page: number): Promise<ActivityPage> {
  await requireAdmin(ACTIVITY_PATH);
  const { shown, filtered, filter } = await resolve(query);
  if (!filter) return { ...pageWindow(1, 0, ACTIVITY_PER_PAGE), items: [], shown, filtered };
  const window = pageWindow(page, await countActivity(db, filter), ACTIVITY_PER_PAGE);
  const rows = await listActivity(db, filter, {
    limit: ACTIVITY_PER_PAGE,
    offset: pageOffset(window),
  });
  return { ...window, items: rows.map(toActivityItem), shown, filtered };
}

export async function activityExportForAdmin(query: ActivityQuery): Promise<Uint8Array> {
  await requireAdmin(ACTIVITY_PATH);
  const { filter } = await resolve(query);
  const rows = filter ? await listActivity(db, filter, { limit: ACTIVITY_EXPORT_LIMIT }) : [];
  return activitySheet(rows.map(toActivityItem));
}

export async function recentActivityForAdmin(
  of: { userId: string } | { clientId: string },
  returnTo: Route,
): Promise<ActivityItem[]> {
  await requireAdmin(returnTo);
  const rows = await listActivity(db, of, { limit: RECENT_ACTIVITY });
  return rows.map(toActivityItem);
}
