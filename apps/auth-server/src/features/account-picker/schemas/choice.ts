import * as v from "valibot";

/** The account a picker's button is for: its session's id. */
export const AccountChoiceSchema = v.object({ sessionId: v.pipe(v.string(), v.uuid()) });
