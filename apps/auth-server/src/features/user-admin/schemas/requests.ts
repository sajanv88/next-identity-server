import * as v from "valibot";

export const REQUESTS_PER_PAGE = 10;

export const REQUEST_VIEWS = ["pending", "decided"] as const;

/** `?view=` of the requests screen: waiting (the default), or decided. */
export const RequestViewSchema = v.fallback(v.picklist(REQUEST_VIEWS), "pending");

export const DecideRequestSchema = v.object({
  requestId: v.pipe(v.string(), v.uuid()),
  decision: v.picklist(["approve", "deny"]),
  note: v.pipe(
    v.string(),
    v.trim(),
    v.maxLength(500, "Keep the note under 500 characters."),
    v.check((value) => !/\p{Cc}/u.test(value), "Write the note on one line."),
  ),
});

export type DecideRequestInput = v.InferOutput<typeof DecideRequestSchema>;
export type DecideRequestField = keyof typeof DecideRequestSchema.entries;
