import * as v from "valibot";

const encoded = (max: number) => v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]*$/), v.maxLength(max));

/** What the browser's `navigator.credentials.get` answered, as @simplewebauthn/browser sends it. */
export const PasskeyAssertionSchema = v.object({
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
    authenticatorData: encoded(4096),
    signature: encoded(1024),
    userHandle: v.optional(encoded(256)),
  }),
});

export const PasskeySignInSchema = v.object({
  response: PasskeyAssertionSchema,
  oidcQuery: v.pipe(v.string(), v.maxLength(8192)),
  returnTo: v.pipe(v.string(), v.maxLength(2048)),
});

export type PasskeyAssertion = v.InferOutput<typeof PasskeyAssertionSchema>;
