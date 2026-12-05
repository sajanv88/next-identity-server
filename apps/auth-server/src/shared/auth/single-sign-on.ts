import { sso } from "@better-auth/sso";

/** How many providers one admin may add. Anyone else may add none. */
export const MAX_SSO_PROVIDERS = 100;

/** The DNS TXT record that proves a domain is the company's: `_next-identity-<providerId>`. */
export const SSO_DOMAIN_TOKEN_PREFIX = "next-identity";

export const SSO_PROVIDER_FIELDS = {
  name: { type: "string", required: true },
  disabled: { type: "boolean", required: false, defaultValue: false },
  enforced: { type: "boolean", required: false, defaultValue: false },
  allowSignUp: { type: "boolean", required: false, defaultValue: true },
} as const;

/**
 * Company identity providers, over SAML 2.0 or OpenID Connect, added by admins only. A provider
 * signs nobody in until its domain is verified. SAML is stricter than the plugin's defaults:
 * timestamps required, two minutes of clock skew, no SHA-1, and only sign-ins this server
 * started.
 */
export function singleSignOn(isAdmin: (user: unknown) => boolean) {
  return sso({
    providersLimit: (user) => (isAdmin(user) ? MAX_SSO_PROVIDERS : 0),
    domainVerification: { enabled: true, tokenPrefix: SSO_DOMAIN_TOKEN_PREFIX },
    saml: {
      allowIdpInitiated: false,
      requireTimestamps: true,
      clockSkew: 2 * 60 * 1000,
      algorithms: { onDeprecated: "reject" },
    },
    schema: { ssoProvider: { additionalFields: SSO_PROVIDER_FIELDS } },
  });
}
