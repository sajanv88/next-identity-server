// A SAML identity provider for tests: a certificate made at run time, so no key is committed,
// and samlify signing responses with it, as Okta or Entra ID would. `signedRequests` makes it
// ask for signed sign-in requests, as Keycloak, ADFS and Shibboleth do.
import * as samlify from "samlify";
import { selfSignedSigningKey } from "./saml-signing";

export const EMAIL_NAME_ID = "urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress";

export async function createSamlIdp({
  entityId,
  ssoUrl,
  notAfter,
  signedRequests = false,
}: {
  entityId: string;
  ssoUrl: string;
  notAfter?: Date;
  signedRequests?: boolean;
}) {
  const identity = await selfSignedSigningKey("Test identity provider", notAfter);
  const idp = samlify.IdentityProvider({
    entityID: entityId,
    signingCert: identity.certificate,
    privateKey: identity.privateKey,
    wantAuthnRequestsSigned: signedRequests,
    nameIDFormat: [EMAIL_NAME_ID],
    singleSignOnService: [
      { Binding: samlify.Constants.namespace.binding.redirect, Location: ssoUrl },
    ],
  });
  return { idp, metadata: idp.getMetadata(), ...identity };
}
