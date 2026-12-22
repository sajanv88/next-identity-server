import * as v from "valibot";
import { CurrentPasswordSchema, message } from "@/shared/validation/fields";

const PASSKEY_NAME_MAX = 64;

const encoded = (max: number) => v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]*$/), v.maxLength(max));

const OptionalNameSchema = v.pipe(
  v.optional(v.string(), ""),
  v.trim(),
  v.maxLength(PASSKEY_NAME_MAX, message("passkeyNameLength")),
);

export const PasskeyNameSchema = v.pipe(
  v.string(),
  v.trim(),
  v.nonEmpty(message("passkeyNameRequired")),
  v.maxLength(PASSKEY_NAME_MAX, message("passkeyNameLength")),
);

/** Field order is the order focus moves through on errors. */
export const AddPasskeySchema = v.object({
  name: OptionalNameSchema,
  password: CurrentPasswordSchema,
});
export type AddPasskeyField = "name" | "password";
export const ADD_PASSKEY_FIELDS = ["name", "password"] as const satisfies AddPasskeyField[];

/** What the browser's `navigator.credentials.create` answered, as @simplewebauthn/browser sends it. */
export const PasskeyRegistrationSchema = v.object({
  id: encoded(1366),
  rawId: encoded(1366),
  type: v.literal("public-key"),
  authenticatorAttachment: v.optional(v.picklist(["platform", "cross-platform"])),
  clientExtensionResults: v.pipe(
    v.record(v.string(), v.unknown()),
    v.check((value) => JSON.stringify(value).length <= 1024),
  ),
  response: v.object({
    clientDataJSON: encoded(4096),
    attestationObject: encoded(16384),
    authenticatorData: v.optional(encoded(4096)),
    publicKey: v.optional(encoded(1024)),
    publicKeyAlgorithm: v.optional(v.number()),
    transports: v.optional(v.pipe(v.array(v.pipe(v.string(), v.maxLength(32))), v.maxLength(10))),
  }),
});

export const FinishAddPasskeySchema = v.object({
  response: PasskeyRegistrationSchema,
  name: OptionalNameSchema,
});

export const RenamePasskeySchema = v.object({ name: PasskeyNameSchema });

export const PasskeyIdSchema = v.pipe(v.string(), v.uuid());

export type PasskeyRegistration = v.InferOutput<typeof PasskeyRegistrationSchema>;
