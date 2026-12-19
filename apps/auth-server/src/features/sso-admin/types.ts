import type { IdpDocumentProblem } from "@/shared/auth/idp-documents";
import type { FieldErrors } from "@/shared/validation/field-errors";
import type { ADD_OIDC_PROVIDER_FIELDS, ADD_SAML_PROVIDER_FIELDS } from "./schemas/sso-provider";
import type { SamlMetadataProblem } from "./server/saml-metadata";

export type SsoProblem =
  | `issuer-${IdpDocumentProblem}`
  | `metadata-${IdpDocumentProblem}`
  | SamlMetadataProblem
  | "metadata-missing"
  | "metadata-other-idp"
  | "domain-taken"
  | "id-taken"
  | "not-found"
  | "changed"
  | "confirmation"
  | "sessions-not-ended"
  | "failed";

export type SsoResult<T extends object = object> =
  | ({ ok: true } & T)
  | { ok: false; problem: SsoProblem };

/** What the provider's page shows. Never the client secret. */
export type SsoProviderView = {
  providerId: string;
  name: string;
  protocol: "oidc" | "saml";
  /** What the IdP's app needs, and what we know of it: one of the two, by protocol. */
  oidc?: { issuer: string; clientId: string | undefined; redirectUri: string } | undefined;
  saml?:
    | {
        acsUrl: string;
        /** Ours, when the IdP asks for signed requests: in our metadata, or to upload there. */
        requestSigningCertificate: string | undefined;
        entityId: string;
        metadataUrl: string;
        idpEntityId: string | undefined;
        certificatesExpire: string[];
        certificateWarning: "expired" | "soon" | undefined;
      }
    | undefined;
  /** The organization's domains, each verified on its own. */
  domains: { domain: string; verified: boolean; record: { name: string; value: string } }[];
  domainVerified: boolean;
  disabled: boolean;
  /** Its organization's "require single sign-on", for every provider the organization has. */
  enforced: boolean;
  /** Its organization's "require two-factor", for its managed accounts outside single sign-on. */
  requireTwoFactor: boolean;
  /** Who it signs in for; the platform's organizations set "require single sign-on" themselves. */
  organization: { name: string; fromPlatform: boolean } | undefined;
  allowSignUp: boolean;
  accounts: number;
};

type AddField =
  | (typeof ADD_OIDC_PROVIDER_FIELDS)[number]
  | (typeof ADD_SAML_PROVIDER_FIELDS)[number];

/** What was typed, to fill the form again after a refusal. Not the secret. */
export type AddProviderValues = Record<Exclude<AddField, "clientSecret"> | "protocol", string>;

export type AddProviderState =
  | {
      status: "editing";
      attempt: number;
      values: AddProviderValues;
      errors?: FieldErrors<AddField> | undefined;
      formError?: string | undefined;
    }
  | { status: "added"; attempt: number; providerId: string; name: string };

/** Any of the provider page's forms. */
export type ProviderFormState = {
  attempt: number;
  done?: boolean | undefined;
  /** What happened, for the form to say: the domains still missing their records. */
  notice?: string | undefined;
  formError?: string | undefined;
  errors?: Record<string, string | undefined> | undefined;
};
