import { Alert, AlertDescription, AlertTitle } from "@nuvui/react";
import adminSso from "@/content/docs/admin-sso.png";
import newSsoProvider from "@/content/docs/new-sso-provider.png";
import ssoProvider from "@/content/docs/sso-provider.png";
import ssoProviderSaml from "@/content/docs/sso-provider-saml.png";
import ssoSignIn from "@/content/docs/sso-sign-in.webp";
import { Code } from "../../code/code";
import { Section, Subheading } from "../article/article";
import { C, DataTable, DocsLink } from "../content/content";
import { Shot } from "../shot/shot";
import { Step, Steps } from "../steps/steps";

export function SingleSignOn() {
  return (
    <Section id="sso" title="Single sign-on for companies">
      <p className="article__text">
        A company's people sign in through its own identity provider (Okta, Microsoft Entra ID,
        Google Workspace, Keycloak) instead of with a password here. You add each company on{" "}
        <C>/admin/sso</C>, over OpenID Connect or SAML, with its email domains; nothing needs
        setting or restarting. Unlike the <a href="#social">sign-in buttons</a>, a provider is found
        from the email address someone types, so a hundred companies don't mean a hundred buttons.
      </p>
      <Steps>
        <Step title="Add the company's identity provider">
          <p className="article__text">
            In the company's identity provider, create an app for the auth server first. Then, on{" "}
            <C>/admin/sso</C>, press <strong>New provider</strong>:
          </p>
          <DataTable
            caption="What each protocol asks for"
            head={["Protocol", "You give", "Notes"]}
            rows={[
              [
                "OpenID Connect",
                "The issuer, the client ID and secret, and the email domains",
                "The server reads the endpoints from the issuer's discovery document, over https from a public address.",
              ],
              [
                "SAML",
                "The metadata URL or the metadata XML, and the email domains",
                "The metadata needs a sign-in address for HTTP-Redirect and a signing certificate.",
              ],
            ]}
          />
          <Shot
            src={newSsoProvider}
            alt="The New identity provider dialog, with SAML chosen, Globex as the name, its metadata XML pasted in and globex.com as the email domain."
            caption="Adding Globex from its SAML metadata."
          />
          <p className="article__text">
            Free mail domains (gmail.com, outlook.com and the like) are refused: anyone can have an
            address there. Each provider gets an organization of its own, named after it, and a
            domain belongs to one organization.
          </p>
        </Step>
        <Step title="Give its identity provider what it needs">
          <p className="article__text">
            The provider's page lists what goes back into the company's app, with a copy button on
            each. For OpenID Connect, the redirect URI, and the <C>openid</C>, <C>email</C> and{" "}
            <C>profile</C> scopes:
          </p>
          <Code
            language="text"
            title="Redirect URI"
            label="Redirect URI"
            code="https://auth.example.com/api/auth/sso/callback/<provider id>"
          />
          <p className="article__text">
            For SAML, the ACS URL, the entity ID, or simply our metadata's address, which holds
            both. The identity provider sends the email address as the NameID and signs its
            assertions.
          </p>
          <Shot
            src={ssoProviderSaml}
            alt="The In the identity provider card for Globex: the ACS URL, the entity ID and our metadata's address with Copy buttons, our signing certificate, Globex's entity ID, when its certificate expires, and a form to replace its metadata."
            caption="What Globex's identity provider needs. It asks for signed requests, so the page shows our signing certificate too."
          />
        </Step>
        <Step title="Verify its domains">
          <p className="article__text">
            Nobody signs in through a provider until each of its domains is verified. The company
            creates a TXT record for each, with the name and value the page shows, then you press{" "}
            <strong>Check the records</strong>. Changing the domains asks for it again.
          </p>
          <Code
            language="text"
            title="DNS"
            label="TXT record"
            code={`_next-identity.globex.com.  TXT  "next-identity-domain=<the value on the page>"`}
          />
          <Shot
            src={ssoProvider}
            alt="Globex's page: SAML, no accounts yet, Domains not verified; the TXT record's name and value for globex.com with Copy buttons, a Check the records button, and the email domains."
            caption="Globex's page before its domain is verified."
          />
        </Step>
        <Step title="Choose how it signs people in">
          <DataTable
            caption="A provider's settings"
            head={["Setting", "What it does"]}
            rows={[
              [
                "Enabled",
                "Off, nobody signs in through it, and every session that came through it ends, with those people's apps' tokens.",
              ],
              [
                "Require single sign-on",
                "People at its domains can't sign in any other way: a password, a link or a sign-in button is refused once it's checked. Admins always can, so an outage at the company can't lock out those who'd fix it.",
              ],
              [
                "Create accounts on first sign-in",
                "Off, only people who already have an account here sign in through it.",
              ],
            ]}
          />
          <Shot
            src={adminSso}
            alt="The Single sign-on page: Globex, SAML, globex.com, Domains not verified; and Acme, OpenID Connect, acme.com, 3 accounts, Required."
            caption="Acme is verified and required; Globex waits for its DNS record."
          />
        </Step>
      </Steps>

      <Subheading id="sso-sign-in">How people sign in</Subheading>
      <p className="article__text">
        Once a provider is verified, the sign-in page links to{" "}
        <strong>Sign in with single sign-on</strong>. Someone types their work email and goes on to
        their company's sign-in page, and back. Inside an app's sign-in, they're back in the app
        afterwards: it gets the same ID token whichever way they signed in.
      </p>
      <Shot
        src={ssoSignIn}
        alt="The Sign in with single sign-on page: a Work email field with katherine@acme.com, and a Continue button."
        caption="People whose company signs them in start with their work email."
      />
      <ul className="article__list">
        <li>
          Their email counts as confirmed when it's at one of the provider's verified domains.
        </li>
        <li>
          Someone who already has an account here with that email, confirmed, is linked to the
          provider the first time.
        </li>
        <li>
          The company's identity provider asks for the second factor, so a sign-in through it
          doesn't ask for this server's code, even for someone who must have two-factor.
        </li>
      </ul>
      <p className="article__text">
        An app that already knows who is signing in can skip that step: it adds{" "}
        <C>login_hint=ada@acme.com</C> to its authorization request (with nextidp,{" "}
        <C>/auth/login?login_hint=…</C>), and someone at a verified provider's domain goes straight
        to their company's sign-in page. With Turnstile on, they see the work email page first,
        filled in, since a redirect can't pass the security check.
      </p>

      <Subheading id="sso-saml">SAML in particular</Subheading>
      <ul className="article__list">
        <li>
          Assertions must be signed, with SHA-256 or better (SHA-1 is refused), and must answer a
          sign-in this server started: a response the identity provider sends unasked is refused.
        </li>
        <li>
          Keycloak, ADFS and Shibboleth ask for signed sign-in requests. A provider whose metadata
          says so gets a key of its own, and our metadata carries its certificate, which its
          identity provider imports. The key only signs requests, so it can't sign anyone in.
        </li>
        <li>
          The page shows when the provider's signing certificate expires, and warns 30 days before.
          Once it has a new one, paste its new metadata: metadata from another identity provider is
          refused, since the accounts belong to the first one's people.
        </li>
      </ul>

      <Subheading id="sso-providers">Notes for common providers</Subheading>
      <DataTable
        caption="Where things go in each identity provider"
        head={["Provider", "OpenID Connect", "SAML"]}
        rows={[
          [
            "Okta",
            "A Web app; its sign-in redirect URI is the redirect URI. The issuer is your Okta domain.",
            "A SAML 2.0 app: Single sign-on URL is the ACS URL, Audience URI the entity ID, Name ID format EmailAddress. Then its metadata URL.",
          ],
          [
            "Microsoft Entra ID",
            "An app registration with a Web redirect URI and a client secret. The issuer is https://login.microsoftonline.com/<tenant ID>/v2.0.",
            "An enterprise application: Identifier is the entity ID, Reply URL the ACS URL, the unique user identifier user.mail. Then its App Federation Metadata URL.",
          ],
          [
            "Google Workspace",
            "Use SAML: Google's OpenID Connect doesn't keep to one company.",
            "A custom SAML app: ACS URL, Entity ID, Name ID format EMAIL. Download its metadata and paste the XML.",
          ],
          [
            "Keycloak",
            "A confidential client with the redirect URI as a valid redirect URI. The issuer is https://<host>/realms/<realm>.",
            "A SAML client whose client ID is the entity ID, with the ACS URL, signed assertions and an email Name ID. Import our metadata, or our signing certificate, and require client signatures. Its metadata: https://<host>/realms/<realm>/protocol/saml/descriptor.",
          ],
        ]}
      />
      <Alert intent="info">
        <AlertTitle>One provider for everyone, without a domain?</AlertTitle>
        <AlertDescription>
          To put a single company provider beside Google and GitHub as a button, set <C>SSO_*</C>{" "}
          instead, as <a href="#social">social sign-in</a> shows.
        </AlertDescription>
      </Alert>
      <p className="article__text">
        Is your product the one with company customers? Let it create their organizations and hand
        each company's admin a setup link, instead of adding every provider here:{" "}
        <DocsLink page="organizations">Organizations</DocsLink>.
      </p>
    </Section>
  );
}
