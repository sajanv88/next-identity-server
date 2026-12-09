import type { FieldErrors } from "@/shared/validation/field-errors";
import type { AddOriginField } from "./schemas/origin";

/** A row of the list: the deployment's origins first, which can't be removed here. */
export type TrustedOriginRow =
  | { source: "deployment"; origin: string }
  | {
      source: "added";
      id: string;
      origin: string;
      label: string | null;
      /** The admin's name, or null once their account is deleted. */
      addedBy: string | null;
      /** ISO 8601. */
      addedAt: string;
    };

export type TrustedOriginsList = {
  rows: TrustedOriginRow[];
  /** How many admins added, against MAX_ADDED_ORIGINS. */
  added: number;
};

/** Why an origin wasn't added. */
export type AddOriginProblem = "own-origin" | "deployment" | "duplicate" | "insecure" | "limit";

/** The values typed into the form, sent back so a failed attempt keeps them. */
export type AddOriginValues = { origin: string; label: string };

export type AddOriginState =
  | {
      status: "editing";
      values: AddOriginValues;
      errors?: FieldErrors<AddOriginField> | undefined;
      formError?: string | undefined;
      attempt: number;
    }
  /** Added: the dialog closes and the list shows it. */
  | { status: "added"; origin: string; attempt: number };
