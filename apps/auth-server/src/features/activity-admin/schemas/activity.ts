import { ACTIVITY_EVENT_TYPES, type ActivityEventType } from "@repo/db";
import * as v from "valibot";

export const ACTIVITY_PER_PAGE = 50;

export const ACTIVITY_EXPORT_LIMIT = 10_000;

export const RECENT_ACTIVITY = 20;

const types = ACTIVITY_EVENT_TYPES as readonly [ActivityEventType, ...ActivityEventType[]];

const Day = v.pipe(
  v.string(),
  v.isoDate(),
  v.transform((day) => new Date(`${day}T00:00:00Z`)),
);

/** Each part on its own: a wrong one (an old link, a typed address) is left out, not an error. */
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

type Query = string | string[] | null | undefined;

const one = (value: Query) => (Array.isArray(value) ? value[0] : value) || undefined;

export function parseActivityQuery(get: (name: string) => Query): ActivityQuery {
  return v.parse(ActivityQuerySchema, {
    type: one(get("type")),
    user: one(get("user")),
    email: one(get("email")),
    app: one(get("app")),
    outcome: one(get("outcome")),
    from: one(get("from")),
    to: one(get("to")),
  });
}
