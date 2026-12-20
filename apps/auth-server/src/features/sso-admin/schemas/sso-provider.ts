import * as v from "valibot";

import {
  domainList,
  isEmailDomain,
  isPublicMailDomain,
  MAX_ORGANIZATION_DOMAINS,
} from "@/shared/validation/email-domains";

export { domainList };

export const MAX_SSO_DOMAINS = MAX_ORGANIZATION_DOMAINS;

export const DomainsSchema = v.pipe(
  v.string("Add the company's email domain."),
  v.transform(domainList),
  v.minLength(1, "Add the company's email domain."),
  v.maxLength(MAX_SSO_DOMAINS, `Add at most ${MAX_SSO_DOMAINS} domains.`),
  v.check(
    (domains) => domains.every(isEmailDomain),
    "Write each domain as it appears after the @, like example.com.",
  ),
  v.check(
    (domains) => !domains.some(isPublicMailDomain),
    "Anyone can have an address at a free mail service, so it can't belong to one company.",
  ),
);

const NameSchema = v.pipe(
  v.string("Give the provider a name."),
  v.trim(),
  v.nonEmpty("Give the provider a name."),
  v.maxLength(60, "Keep the name under 60 characters."),
);

const IssuerSchema = v.pipe(
  v.string("Enter the issuer."),
  v.trim(),
  v.nonEmpty("Enter the issuer."),
  v.check(
    (value) => URL.canParse(value),
    "Write the issuer in full, like https://login.example.com.",
  ),
);

const ClientIdSchema = v.pipe(
  v.string("Enter the client ID."),
  v.trim(),
  v.nonEmpty("Enter the client ID."),
  v.maxLength(255, "That client ID is too long."),
);

const ClientSecretSchema = v.pipe(
  v.string("Enter the client secret."),
  v.trim(),
  v.nonEmpty("Enter the client secret."),
  v.maxLength(1000, "That client secret is too long."),
);

const MAX_METADATA_BYTES = 100 * 1024;

const MetadataUrlSchema = v.pipe(
  v.optional(v.string(), ""),
  v.trim(),
  v.check(
    (value) => value === "" || URL.canParse(value),
    "Write the address in full, with https://.",
  ),
);

const MetadataXmlSchema = v.pipe(
  v.optional(v.string(), ""),
  v.trim(),
  v.check(
    (value) => new TextEncoder().encode(value).length <= MAX_METADATA_BYTES,
    "That metadata is too large.",
  ),
);

export const ProviderIdSchema = v.pipe(v.string(), v.regex(/^[a-z0-9][a-z0-9-]{0,62}$/));

export const AddOidcProviderSchema = v.object({
  name: NameSchema,
  issuer: IssuerSchema,
  clientId: ClientIdSchema,
  clientSecret: ClientSecretSchema,
  domains: DomainsSchema,
});

export const ADD_OIDC_PROVIDER_FIELDS = [
  "name",
  "issuer",
  "clientId",
  "clientSecret",
  "domains",
] as const;

export type AddOidcProviderInput = v.InferOutput<typeof AddOidcProviderSchema>;

export const AddSamlProviderSchema = v.object({
  name: NameSchema,
  metadataUrl: MetadataUrlSchema,
  metadataXml: MetadataXmlSchema,
  domains: DomainsSchema,
});

export const ADD_SAML_PROVIDER_FIELDS = ["name", "metadataUrl", "metadataXml", "domains"] as const;

export type AddSamlProviderInput = v.InferOutput<typeof AddSamlProviderSchema>;

/** Where a SAML provider's metadata comes from: an address to fetch, or the XML itself. */
export type MetadataSource = { metadataUrl: string; metadataXml: string };

export const ProviderMetadataSchema = v.object({
  providerId: ProviderIdSchema,
  metadataUrl: MetadataUrlSchema,
  metadataXml: MetadataXmlSchema,
});

const Checked = v.pipe(
  v.optional(v.string(), ""),
  v.transform((value) => value === "on"),
);

export const ProviderSettingsSchema = v.object({
  providerId: ProviderIdSchema,
  name: NameSchema,
  enabled: Checked,
  enforced: Checked,
  requireTwoFactor: Checked,
  allowSignUp: Checked,
});

export type ProviderSettingsInput = v.InferOutput<typeof ProviderSettingsSchema>;

export const ProviderDomainsSchema = v.object({
  providerId: ProviderIdSchema,
  domains: DomainsSchema,
});

export const ProviderSecretSchema = v.object({
  providerId: ProviderIdSchema,
  clientSecret: ClientSecretSchema,
});

export const ProviderRefSchema = v.object({ providerId: ProviderIdSchema });

export const DeleteProviderSchema = v.object({
  providerId: ProviderIdSchema,
  confirmation: v.pipe(v.string(), v.trim(), v.nonEmpty("Type the provider's name to confirm.")),
});
