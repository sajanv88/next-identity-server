import type { SsoProblem } from "./types";

/** What each problem with a provider says, on the admin screen and the setup page. */
export const SSO_PROBLEMS: Record<SsoProblem, string> = {
  "issuer-invalid-url": "Use the issuer's https:// address.",
  "issuer-unreachable": "We couldn't reach the issuer. Check the address, and that it's public.",
  "issuer-refused": "The issuer didn't answer with its discovery document. Check the address.",
  "issuer-too-large": "The issuer's discovery document is too large.",
  "issuer-unreadable": "The issuer answered with something that isn't a discovery document.",
  "issuer-incomplete": "The issuer's discovery document is missing endpoints we need.",
  "issuer-private-address":
    "The issuer's endpoints are on an internal address. Use your identity provider's public address.",
  "issuer-issuer-mismatch":
    "The discovery document names another issuer. Use the exact issuer it names.",
  "metadata-invalid-url": "Use the metadata's https:// address.",
  "metadata-unreachable": "We couldn't reach that address. Check it, and that it's public.",
  "metadata-refused": "That address didn't answer with metadata. Check it, or paste the XML.",
  "metadata-too-large": "That metadata is too large.",
  "metadata-unreadable": "That isn't SAML metadata we can read. Paste the IdP's metadata XML.",
  "metadata-incomplete": "That metadata is missing what we need.",
  "metadata-issuer-mismatch": "That metadata is for another identity provider.",
  "metadata-private-address": "That address is internal. Use a public one, or paste the XML.",
  "metadata-no-redirect":
    "The metadata has no HTTP-Redirect sign-in address, which is how we send people there.",
  "metadata-no-certificate":
    "The metadata has no signing certificate, so its sign-ins couldn't be checked.",
  "metadata-missing": "Paste the IdP's metadata XML, or its address.",
  "metadata-other-idp":
    "That metadata is for another identity provider. Add it as a new provider instead.",
  "domain-taken": "Another provider already signs in one of these domains.",
  "id-taken": "Another provider was added with that name in the meantime. Reload the page.",
  "not-found": "This provider is gone. Reload the page.",
  changed: "The domains changed while they were checked. Check them again.",
  confirmation: "Type the provider's name exactly.",
  "sessions-not-ended":
    "It's off, but the sessions that came through it couldn't be ended. Save again to end them.",
  failed: "The server couldn't save the provider. The reason is in its log.",
};
