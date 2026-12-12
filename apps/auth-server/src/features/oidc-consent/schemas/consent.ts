import * as v from "valibot";
import { message } from "@/shared/validation/fields";

/** The two buttons of the consent form, each a submitter with name="decision". */
export const ConsentDecisionSchema = v.object({
  decision: v.picklist(["allow", "deny"], message("consentDecision")),
});

export type ConsentDecision = v.InferOutput<typeof ConsentDecisionSchema>["decision"];
