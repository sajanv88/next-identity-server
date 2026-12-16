import { Alert, AlertDescription, AlertTitle } from "@nuvui/react";
import consent from "@/content/docs/consent.webp";
import mcpClients from "@/content/docs/mcp-clients.png";
import mcpConsent from "@/content/docs/mcp-consent.webp";
import newService from "@/content/docs/new-service.png";
import registrationToken from "@/content/docs/registration-token.png";
import { Code } from "../../code/code";
import { Section, Subheading } from "../article/article";
import { C, DataTable } from "../content/content";
import { Shot } from "../shot/shot";
import { Step, Steps } from "../steps/steps";

export function Scopes() {
  return (
    <Section id="scopes" title="Scopes">
      <p className="article__text">
        A scope is something an app asks for and the user agrees to on the consent screen. Four come
        with OpenID Connect; you add your own for your APIs.
      </p>
      <DataTable
        caption="The scopes"
        head={["Scope", "What the app gets"]}
        rows={[
          [<C key="o">openid</C>, "An ID token: who signed in (sub). Every sign-in asks for it."],
          [<C key="p">profile</C>, "Their name and picture."],
          [<C key="e">email</C>, "Their email address, and whether it's confirmed."],
          [
            <C key="f">offline_access</C>,
            "A refresh token, so the app can stay signed in. It rotates on every use.",
          ],
          [
            <C key="a">crm, booking…</C>,
            "Your API scopes, from OAUTH_API_SCOPES. The consent screen describes each one.",
          ],
        ]}
      />
      <Steps>
        <Step title="Offer your API scopes">
          <Code
            language="dotenv"
            title=".env"
            label="API scopes"
            code="OAUTH_API_SCOPES=crm,booking"
          />
          <p className="article__text">
            They're published in discovery (<C>scopes_supported</C>) beside the four above.
          </p>
        </Step>
        <Step title="Give them to the apps that need them">
          <p className="article__text">
            An app may ask only for the scopes it was registered with: anything else is refused with{" "}
            <C>invalid_scope</C>. Give a client its scopes in the provisioning file (next part).
          </p>
        </Step>
        <Step title="Ask for them at sign-in">
          <Code
            language="text"
            title="The authorization request"
            label="Asking for a scope"
            code="scope=openid profile email offline_access crm"
          />
        </Step>
      </Steps>
      <Shot
        src={consent}
        alt="The consent screen: Allow Sajan's Org CRM to use your account? It lists Know it's you, Your name and picture, Your email address, and Act for you in crm, then that you go back to app.localtest.me, with Deny and Allow buttons and the signed-in account."
        caption="What the user agrees to: each scope in words, the API scope included. An app registered as first party skips this screen."
      />
    </Section>
  );
}

export function Resources() {
  return (
    <Section id="resources" title="Your APIs (resources)">
      <p className="article__text">
        An API that trusts the auth server needs an access token meant for it, and only for it. Name
        each API by its URL (an RFC 8707 resource): a token asked for with that resource is a signed
        JWT whose audience is that API, which it checks against the published keys with no call to
        the auth server.
      </p>
      <Steps>
        <Step title="List your APIs">
          <Code
            language="dotenv"
            title=".env"
            label="Resources"
            code={`OAUTH_RESOURCES=https://api.example.com
OAUTH_API_SCOPES=crm,booking`}
          />
          <p className="article__text">
            https in production. They're added to the database when the server starts; removing one
            from the list doesn't delete it.
          </p>
          <p className="article__text">
            Tokens last 10 minutes, and refresh tokens 30 days, unless you set{" "}
            <C>ACCESS_TOKEN_LIFETIME</C>, <C>ID_TOKEN_LIFETIME</C> and <C>REFRESH_TOKEN_LIFETIME</C>{" "}
            (<C>15m</C>, <C>8h</C>, <C>30d</C>). One API's tokens can last less, after a space:{" "}
            <C>https://pay.example.com access=5m refresh=8h</C>.
          </p>
          <p className="article__text">
            An MCP server is marked with <C>mcp</C> after its URL. With <C>MCP_CLIENT_HOSTS</C> set
            (the hosts your agents' metadata documents are on), agents sign in with a Client ID
            Metadata Document: they always see the consent screen, and get tokens only for the MCP
            servers. A client without a metadata document registers itself instead, which needs{" "}
            <C>CLIENT_REGISTRATION</C>: <C>open</C>, or <C>token</C> for only the clients given a
            registration token (<a href="#resources-mcp">below</a>); registered clients nobody signs
            in with are deleted after 7 days.
          </p>
        </Step>
        <Step title="Link each app to the APIs it may call">
          <p className="article__text">
            Only a linked app gets a token for an API; any other is refused with{" "}
            <C>invalid_target</C>. On <C>/admin/clients</C>, check its APIs and API scopes in New
            client or Edit. A <strong>Service</strong> calls the API as itself, with client
            credentials and at least one scope; the management API is offered to services only.
            Unchecking an API stops new tokens for it, refreshes included; tokens already issued
            last until they expire.
          </p>
          <Shot
            src={newService}
            narrow
            alt="The New client dialog with Service selected: a Name field filled with Sajan's Org Reports, no redirect URIs, the API https://crm.localtest.me checked and the API scope crm checked."
            caption="A service for the CRM API: nobody signs in to it, so it has no redirect URIs."
          />
          <p className="article__text">
            Or declare them in a file, for the same clients in every environment. A <C>web</C>{" "}
            client signs people in; a <C>machine</C> client is a service. Clients the file creates
            are marked <strong>Provisioned</strong> on the screen and can't be edited there: the
            next run would undo it.
          </p>
          <Code
            language="json"
            title="clients.json"
            label="Clients linked to an API"
            code={`{
  "clients": [
    {
      "type": "web",
      "name": "Sajan's Org CRM",
      "redirectUris": ["https://crm.example.com/callback"],
      "scopes": ["crm"],
      "resources": ["https://api.example.com"]
    },
    {
      "type": "machine",
      "name": "Nightly jobs",
      "scopes": ["crm"],
      "resources": ["https://api.example.com"]
    }
  ]
}`}
          />
          <Code
            language="sh"
            title="Terminal"
            label="Provision"
            code={`pnpm clients:provision clients.json
# Sajan's Org CRM: created (client ID <its client ID>)
#   client secret, shown only now: <its secret>`}
          />
          <p className="article__text">
            An MCP server that calls one of your APIs for the person gets a client too, with{" "}
            <C>tokenExchange</C>: the token it was sent (<C>from</C> its own API) can then be traded
            at the token endpoint for one meant for an API it names in <C>to</C>, with no more than
            the scopes listed. Without a policy, a client can't exchange anything.
          </p>
        </Step>
        <Step title="Ask for a token for the API">
          <p className="article__text">
            Add <C>resource</C> to the token request (or the authorization request). A service uses
            client credentials:
          </p>
          <Code
            language="sh"
            title="Terminal"
            label="A service's token"
            code={`curl -X POST https://auth.example.com/api/auth/oauth2/token \\
  -u "$CLIENT_ID:$CLIENT_SECRET" \\
  -d grant_type=client_credentials \\
  -d scope=crm \\
  -d resource=https://api.example.com`}
          />
        </Step>
        <Step title="Check it in the API">
          <Code
            language="ts"
            title="require-token.ts"
            label="Checking a token"
            code={`import { createRemoteJWKSet, jwtVerify } from "jose";

const issuer = "https://auth.example.com";
const keys = createRemoteJWKSet(new URL("/jwks", issuer));

export async function requireToken(authorization: string | undefined, scope: string) {
  const token = authorization?.match(/^Bearer (.+)$/)?.[1];
  if (!token) throw new Error("No access token");
  const { payload } = await jwtVerify(token, keys, {
    issuer,
    audience: "https://api.example.com", // this API
    algorithms: ["RS256"],
  });
  if (!String(payload.scope).split(" ").includes(scope)) throw new Error("Missing scope");
  return payload; // sub for a person, client_id for a service
}`}
          />
          <p className="article__text">
            jose keeps the keys and fetches them again only for a key it doesn't know, so each
            request is checked without a call to this server. <a href="#nextidp-api">nextidp</a>{" "}
            does the same, and answers a token it can't check, while the keys can't be fetched, with
            a 503 instead of letting it through.
          </p>
        </Step>
      </Steps>
      <Subheading id="resources-without">Without a resource</Subheading>
      <p className="article__text">
        A token asked for without <C>resource</C> is opaque: for <C>/oauth2/userinfo</C> and
        introspection, not for your APIs.
      </p>
      <Alert intent="info">
        <AlertTitle>Signing out of every app</AlertTitle>
        <AlertDescription>
          Give a web client a <C>backchannelLogoutUri</C> in the file, and when a user's session
          ends here, the app is sent a signed logout token for it (for sessions where it holds a
          refresh token).
        </AlertDescription>
      </Alert>
      <Subheading id="resources-mcp">MCP clients, step by step</Subheading>
      <p className="article__text">
        With <C>CLIENT_REGISTRATION=token</C>, an MCP client registers itself only with a
        registration token. Make one under Registration tokens on <C>/admin/clients</C>, and give it
        to whoever sets the client up: it registers clients until it expires or reaches its number.
      </p>
      <Shot
        src={registrationToken}
        narrow
        alt="Agents for the team is ready: the registration token, starting nrt_, with a Copy button, when it stops working, and a warning to copy it now because only its hash is stored."
        caption="A registration token, shown once. The client sends it as a Bearer token when it registers."
      />
      <p className="article__text">
        The person then signs in and sees the consent screen as for any app, which says the app
        added itself, and where the answer goes.
      </p>
      <Shot
        src={mcpConsent}
        alt="The consent screen: Allow Desktop agent to use your account? It asks to act for you in crm, warns that your administrators haven't added this app because it registered itself and runs on this device, and says you go back to an app on this device at 127.0.0.1:33418, with Deny and Allow buttons."
        caption="A desktop agent after registering itself: it gets tokens only for the MCP servers, and only once the person allows it."
      />
      <p className="article__text">
        On <C>/admin/clients</C>, a client that registered itself is marked Registered (Discovered
        for one with a metadata document) and can only be disabled or enabled: it would register
        again if deleted. A client with a <C>tokenExchange</C> policy is marked Token exchange.
      </p>
      <Shot
        src={mcpClients}
        alt="The OIDC clients page: Desktop agent marked Registered with its loopback redirect, Sajan's Org MCP server marked Token exchange, and the other clients; below, Registration tokens with Agents for the team, 1 of 10 clients registered, when it expires and was last used, and Revoke."
        caption="The clients page after: the registered client, the MCP server that exchanges tokens, and the token with how many clients it has registered."
      />
    </Section>
  );
}
