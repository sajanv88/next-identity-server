import { ACTIVITY_EVENT_TYPES, type ActivityEventType } from "@repo/db";
import * as v from "valibot";

export const ACTIVITY_PER_PAGE = 50;

/** Events on a person's or an app's page, before "See all". */
export const RECENT_ACTIVITY = 20;

const types = ACTIVITY_EVENT_TYPES as readonly [ActivityEventType, ...ActivityEventType[]];

/** A day as a date input writes it. */
const Day = v.pipe(
  v.string(),
  v.isoDate(),
  v.transform((day) => new Date(`${day}T00:00:00Z`)),
);

/**
 * The query of /admin/activity, each part on its own: a part that's wrong is left out, not an
 * error, as an address typed by hand or an old link may have one.
 */
export const ActivityQuerySchema = v.object({
  type: v.fallback(v.optional(v.picklist(types)), undefined),
  user: v.fallback(v.optional(v.pipe(v.string(), v.uuid())), undefined),
  email: v.fallback(
    v.optional(v.pipe(v.string(), v.trim(), v.toLowerCase(), v.maxLength(254), v.email())),
    undefined,
  ),
  app: v.fallback(
    v.optional(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(2048))),
    undefined,
  ),
  outcome: v.fallback(v.optional(v.picklist(["ok", "refused"])), undefined),
  from: v.fallback(v.optional(Day), undefined),
  to: v.fallback(v.optional(Day), undefined),
});

export type ActivityQuery = v.InferOutput<typeof ActivityQuerySchema>;
