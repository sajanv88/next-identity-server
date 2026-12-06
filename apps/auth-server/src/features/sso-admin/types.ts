import type { IdpDocumentProblem } from "@/shared/auth/idp-documents";
import type { FieldErrors } from "@/shared/validation/field-errors";
import type { ADD_OIDC_PROVIDER_FIELDS } from "./schemas/sso-provider";

export type SsoProblem =
  | `issuer-${IdpDocumentProblem}`
  | "domain-taken"
  | "not-found"
  | "changed"
  | "confirmation"
  | "failed";

export type SsoResult<T extends object = object> =
  | ({ ok: true } & T)
  | { ok: false; problem: SsoProblem };

/** What the provider's page shows. Never the client secret. */
export type SsoProviderView = {
  providerId: string;
  name: string;
  protocol: "oidc" | "saml";
  issuer: string;
  clientId: string | undefined;
  /** Where the IdP sends people back: it goes in the IdP's app settings. */
  redirectUri: string;
  domains: { domain: string; record: { name: string; value: string } }[];
  domainVerified: boolean;
  disabled: boolean;
  enforced: boolean;
  allowSignUp: boolean;
  accounts: number;
};

type AddField = (typeof ADD_OIDC_PROVIDER_FIELDS)[number];

/** What was typed, to fill the form again after a refusal. Not the secret. */
export type AddProviderValues = Record<Exclude<AddField, "clientSecret">, string>;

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
