import * as v from "valibot";

const ProviderIdSchema = v.pipe(v.string(), v.regex(/^[a-z0-9][a-z0-9-]{0,62}$/));

const NameSchema = v.pipe(
  v.string(),
  v.trim(),
  v.minLength(1, "Give it a name."),
  v.maxLength(100, "Use at most 100 characters."),
);

export const AddOidcSchema = v.object({
  protocol: v.literal("oidc"),
  providerId: ProviderIdSchema,
  name: NameSchema,
  issuer: v.pipe(
    v.string(),
    v.trim(),
    v.check((value) => URL.canParse(value), "Write the issuer in full, with https://."),
  ),
  clientId: v.pipe(v.string(), v.trim(), v.minLength(1, "Paste the client ID."), v.maxLength(500)),
  clientSecret: v.pipe(v.string(), v.minLength(1, "Paste the client secret."), v.maxLength(2000)),
});

export const AddSamlSchema = v.pipe(
  v.object({
    protocol: v.literal("saml"),
    providerId: ProviderIdSchema,
    name: NameSchema,
    metadataUrl: v.pipe(
      v.optional(v.string(), ""),
      v.trim(),
      v.check(
        (value) => value === "" || URL.canParse(value),
        "Write the address in full, with https://.",
      ),
    ),
    metadataXml: v.pipe(
      v.optional(v.string(), ""),
      v.trim(),
      v.check(
        (value) => new TextEncoder().encode(value).length <= 100 * 1024,
        "That metadata is too large.",
      ),
    ),
  }),
  v.forward(
    v.check(
      (input) => input.metadataUrl !== "" || input.metadataXml !== "",
      "Paste the metadata's address, or the XML itself.",
    ),
    ["metadataUrl"],
  ),
);

export const ProviderActionSchema = v.object({ providerId: ProviderIdSchema });

export const RequireSsoSchema = v.object({
  requireSso: v.pipe(
    v.optional(v.string(), ""),
    v.transform((value) => value === "on"),
  ),
});
