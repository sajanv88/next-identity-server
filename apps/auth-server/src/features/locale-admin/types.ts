import type { FieldErrors } from "@/shared/validation/field-errors";
import type { LanguagesField } from "./schemas/languages";

export type LanguagesState = {
  attempt: number;
  errors: FieldErrors<LanguagesField>;
  saved: boolean;
};
