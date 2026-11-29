import * as v from "valibot";

/** How long a new token lasts, in days, as the form offers it. */
export const TOKEN_LIFETIMES = ["1", "7", "30", "90"] as const;

export const MAX_TOKEN_REGISTRATIONS = 1000;

const RegistrationsMessage = `A number from 1 to ${MAX_TOKEN_REGISTRATIONS}.`;

export const CreateRegistrationTokenSchema = v.object({
  name: v.pipe(
    v.string("Say who or what the token is for."),
    v.trim(),
    v.nonEmpty("Say who or what the token is for."),
    v.maxLength(80, "Keep the name under 80 characters."),
  ),
  lifetime: v.pipe(
    v.picklist(TOKEN_LIFETIMES, "Choose how long it lasts."),
    v.transform((days) => Number(days)),
  ),
  // NumberField submits the plain number, such as "25".
  maxRegistrations: v.pipe(
    v.string(RegistrationsMessage),
    v.trim(),
    v.regex(/^\d{1,4}$/, RegistrationsMessage),
    v.transform(Number),
    v.minValue(1, RegistrationsMessage),
    v.maxValue(MAX_TOKEN_REGISTRATIONS, RegistrationsMessage),
  ),
});

export type CreateRegistrationTokenInput = v.InferOutput<typeof CreateRegistrationTokenSchema>;
export type CreateRegistrationTokenField = keyof CreateRegistrationTokenInput;

/** The order the fields appear in, for moving focus to the first one that's wrong. */
export const CREATE_REGISTRATION_TOKEN_FIELDS = ["name", "lifetime", "maxRegistrations"] as const;

export const RegistrationTokenIdSchema = v.pipe(v.string(), v.uuid());
