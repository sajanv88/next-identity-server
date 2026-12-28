import { Alert, AlertDescription, AlertTitle, type TableOfContentsItem } from "@nuvui/react";
import adminOrganizations from "@/content/docs/admin-organizations.png";
import directoryToken from "@/content/docs/directory-token.png";
import { Code } from "../../code/code";
import { Section, Subheading } from "../article/article";
import { C, DataTable, DocsLink, GuideLink } from "../content/content";
import { Shot } from "../shot/shot";
import { Step, Steps } from "../steps/steps";

/** The page's headings, in order. */
export const organizationsContents: TableOfContentsItem[] = [
  { id: "org-model", title: "What an organization is" },
  { id: "org-managed", title: "Managed accounts", depth: 2 },
  { id: "org-turn-on", title: "Turn it on" },
  { id: "org-create", title: "Create an organization" },
  { id: "org-domains", title: "Prove its domains", depth: 2 },
  { id: "org-setup-links", title: "Setup links" },
  { id: "org-policies", title: "Sign-in policies" },
  { id: "org-sign-in", title: "Send people to their organization" },
  { id: "org-invitations", title: "Invitations", depth: 2 },
  { id: "org-claims", title: "What the ID token says", depth: 2 },
  { id: "org-accounts", title: "Manage its accounts" },
  { id: "org-directory", title: "Directory sync" },
  { id: "org-directory-providers", title: "Okta and Entra ID", depth: 2 },
  { id: "org-directory-groups", title: "Its groups, for your roles", depth: 2 },
  { id: "org-nextidp", title: "From nextidp" },
  { id: "org-admins", title: "What the server's admins see" },
];

const API = "https://auth.example.com/api/auth/management/organizations";

export function OrganizationsGuide() {
  return (
    <>
      <Section id="org-model" title="What an organization is">
        <p className="article__text">
          For a product whose customers are companies. Your product, the <em>platform</em>, keeps
          the companies, their members and their roles. The auth server keeps one pool of accounts
          and, for each company, an organization: its name, the email domains it has proven, and how
          its people sign in. A person signs in once and can belong to any number of organizations
          in your product: membership is yours, never the auth server's.
        </p>
        <DataTable
          caption="Who keeps what"
          head={["The auth server keeps", "Your product keeps"]}
          rows={[
            ["Accounts, passwords, two-factor, sessions", "Members, roles, invitations to join"],
            [
              "Each organization's name, domains, company sign-in and sign-in policies",
              "Everything else about the company, under the same id",
            ],
          ]}
        />

        <Subheading id="org-managed">Managed accounts</Subheading>
        <p className="article__text">
          An account whose email is at one of an organization's proven domains, or below one, is a
          managed account: the organization's policies apply to it, and the platform can act on it.
          A server admin's account is never managed, and nor is anyone at another domain, so a guest
          from another company keeps signing in their own way.
        </p>
      </Section>

      <Section id="org-turn-on" title="Turn it on">
        <Steps>
          <Step title="Turn on the API">
            <p className="article__text">
              The organization API is part of the{" "}
              <GuideLink id="security-management">management API</GuideLink>, so it needs both:
            </p>
            <Code
              language="dotenv"
              title=".env"
              label="The organization API"
              code={"MANAGEMENT_API=true\nORGANIZATION_API=true"}
            />
          </Step>
          <Step title="Give the platform a client">
            <p className="article__text">
              A service (client credentials) with the organization scopes and the management API.
              Make it on <C>/admin/clients</C>, or provision it:
            </p>
            <Code
              language="json"
              title="clients.json"
              label="The platform's client"
              code={`{
  "clients": [
    {
      "type": "machine",
      "name": "Platform",
      "scopes": ["organizations:manage", "organizations:accounts"],
      "resources": ["https://auth.example.com/api/auth/management"]
    }
  ]
}`}
            />
            <DataTable
              caption="The organization scopes"
              head={["Scope", "What it allows"]}
              rows={[
                [
                  <C key="s">organizations:manage</C>,
                  "Organizations, their domains, settings and setup links",
                ],
                [
                  <C key="s">organizations:accounts</C>,
                  "Acting on the accounts an organization manages, and reading its directory groups",
                ],
                [
                  <C key="s">organizations:directory</C>,
                  "Its directory sync token, with SCIM=true (see Directory sync)",
                ],
              ]}
            />
          </Step>
          <Step title="Make it the platform">
            <p className="article__text">
              On <C>/admin/organizations</C>, choose the client as the{" "}
              <strong>Platform client</strong> and save. Only that client may use the organization
              API, whatever scopes another one holds; before you choose, it answers nobody (
              <C>not_the_platform</C>). Choosing another client later moves the organizations to it,
              so new credentials keep them.
            </p>
          </Step>
        </Steps>
      </Section>

      <Section id="org-create" title="Create an organization">
        <p className="article__text">
          The platform creates each organization under its own id, a UUID, so both sides call the
          company the same thing. With its token for the management API:
        </p>
        <Code
          language="sh"
          title="Create Acme"
          label="Create an organization"
          code={`curl -X POST ${API} \\
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \\
  -H "X-Acting-User: user_8f2c" \\
  -d '{"id":"7b1e…","name":"Acme","domains":["acme.com"]}'`}
        />
        <p className="article__text">
          Up to ten domains, no free mail (gmail.com and the like), and each domain belongs to one
          organization (<C>domain_taken</C> otherwise). An organization another client made reads as
          none. <C>X-Acting-User</C> is your user who asked: it's recorded with each change, and
          trusted for nothing else.
        </p>
        <DataTable
          caption="Changing an organization"
          head={["Call", "What it does"]}
          rows={[
            [<C key="c">POST /organizations</C>, "Creates one: id, name, domains"],
            [
              <C key="c">GET /organizations/:id</C>,
              "Reads it, with each domain's record and whether it's proven",
            ],
            [<C key="c">POST /:id/rename</C>, "A new name"],
            [
              <C key="c">POST /:id/domains</C>,
              "Replaces its domains; proven ones it keeps stay proven",
            ],
            [<C key="c">POST /:id/verify-domains</C>, "Looks for the DNS records now"],
            [
              <C key="c">POST /:id/settings</C>,
              <a key="c" href="#org-policies">
                Its sign-in policies
              </a>,
            ],
            [
              <C key="c">POST /:id/setup-link</C>,
              <a key="c" href="#org-setup-links">
                A setup link
              </a>,
            ],
            [<C key="c">POST /:id/setup-link/end</C>, "Ends its setup links and setup sessions"],
            [
              <C key="c">POST /:id/delete</C>,
              "Deletes it, with its company sign-in and the accounts that came only through it",
            ],
          ]}
        />

        <Subheading id="org-domains">Prove its domains</Subheading>
        <p className="article__text">
          Nothing applies to a domain until the company proves it owns it, with a TXT record whose
          name and value come back with the organization:
        </p>
        <Code
          language="text"
          title="DNS"
          label="TXT record"
          code={`_next-identity.acme.com.  TXT  "next-identity-domain=<the value it gave>"`}
        />
        <p className="article__text">
          Then <C>verify-domains</C>, or <strong>Check the records</strong> on the setup page,
          proves each domain whose record is there.
        </p>
      </Section>

      <Section id="org-setup-links" title="Setup links">
        <p className="article__text">
          The company's own admin connects its identity provider, without an account here and
          without your product handling their IdP's secrets. Ask for a link and hand it to them:
        </p>
        <Code
          language="sh"
          title="A setup link"
          label="Ask for a setup link"
          code={`curl -X POST ${API}/7b1e…/setup-link -H "Authorization: Bearer $TOKEN"
# {"url":"https://auth.example.com/setup?token=nsl_…","expiresAt":"…"}`}
        />
        <p className="article__text">
          A link works once, for 24 hours. Opening it shows a <strong>Start</strong> button, so a
          chat app's link preview can't use it up; starting keeps that browser on the setup page
          until the link expires. The page reaches that one organization only, and takes them
          through it:
        </p>
        <Steps>
          <Step title="Prove the domains">
            <p className="article__text">The TXT record for each, then Check the records.</p>
          </Step>
          <Step title="Add the identity provider">
            <p className="article__text">
              OpenID Connect from its issuer, or SAML from its metadata, as on{" "}
              <GuideLink id="sso">the admins' screen</GuideLink>. The redirect URI, or the ACS URL
              and entity ID, are shown first, for the app they create in their IdP.
            </p>
          </Step>
          <Step title="Test it, then turn it on">
            <p className="article__text">
              <strong>Test sign-in</strong> signs them in through it once, while it's still off for
              everyone else. <strong>Turn on</strong> works once a test has.
            </p>
          </Step>
          <Step title="Require it, if they want">
            <p className="article__text">
              Their people at the domains then sign in through it only. <strong>I'm done</strong>{" "}
              ends the setup session.
            </p>
          </Step>
        </Steps>
        <p className="article__text">
          A link never turns back on a provider the server's admins turned off, and an admin who
          turns one off during its test ends the test. To stop a setup, the platform calls{" "}
          <C>POST /:id/setup-link/end</C>, or an admin presses <strong>End setup links</strong> on{" "}
          <C>/admin/organizations</C>: every link and setup session of the organization stops
          working. Links also stop when the platform's client changes, and a deleted organization's
          id is never given out again.
        </p>
        <p className="article__text">
          An organization's identity provider signs in only addresses at its proven domains, and
          never a server admin, whose own second factor it would skip.
        </p>
      </Section>

      <Section id="org-policies" title="Sign-in policies">
        <p className="article__text">
          Two settings per organization, for its managed accounts. The platform sets them with{" "}
          <C>POST /:id/settings</C> (<C>{'{"requireSso": true, "requireTwoFactor": true}'}</C>; one
          left out stays as it is).
        </p>
        <DataTable
          caption="An organization's sign-in policies"
          head={["Setting", "What it does"]}
          rows={[
            [
              <C key="s">requireSso</C>,
              "Its people sign in through its identity provider only, while one is on: a password, an emailed link or a social button is refused.",
            ],
            [
              <C key="s">requireTwoFactor</C>,
              "Its people must have two-factor on. Until it is, the two-factor page is the only one they can use, and an app's sign-in waits there and then goes on. A sign-in through its identity provider counts, since the company asks for the second factor.",
            ],
          ]}
        />
        <p className="article__text">
          The server's admins are never held to either, so an outage at the company can't lock out
          those who'd fix it.
        </p>
      </Section>

      <Section id="org-sign-in" title="Send people to their organization">
        <p className="article__text">
          When your product knows which company someone is signing in to, add the organization's id
          to the authorization request, or to a pushed one:
        </p>
        <Code
          language="http"
          title="Authorization request"
          label="The organization hint"
          code="GET /api/auth/oauth2/authorize?client_id=…&scope=openid&organization=7b1e…&…"
        />
        <p className="article__text">
          The sign-in page names the organization, and, once its identity provider is on, puts{" "}
          <strong>Sign in with Acme</strong> above every other way in. Add <C>login_hint</C> too and
          their company's sign-in page gets their email. With nextidp it's{" "}
          <C>/auth/login?organization=7b1e…</C> in every language.
        </p>

        <Subheading id="org-invitations">Invitations</Subheading>
        <p className="article__text">
          To invite someone who may not have an account yet, send <C>prompt=create</C> with their
          email as <C>login_hint</C>. They land on sign-up with the email filled in, and once
          they've confirmed it, the sign-in goes on to your app. Someone already signed in goes
          straight through. With nextidp, <C>/auth/login?prompt=create&login_hint=…</C>.
        </p>

        <Subheading id="org-claims">What the ID token says</Subheading>
        <p className="article__text">
          Two claims say how the person signed in, so your product can decide for itself, such as
          asking for a company sign-in before an admin screen:
        </p>
        <Code
          language="json"
          title="ID token"
          label="How they signed in"
          code={`{
  "sub": "…",
  "auth_methods": ["fed"],
  "sso_org": "7b1e…"
}`}
        />
        <DataTable
          caption="The auth_methods values"
          head={["Value", "Means"]}
          rows={[
            [<C key="v">pwd</C>, "A password"],
            [<C key="v">otp</C>, "A code from an authenticator app"],
            [<C key="v">mfa</C>, "Two factors: a password and a code, or a passkey"],
            [
              <C key="v">pop</C>,
              "A passkey: a key held on their device, unlocked with a fingerprint, face or PIN",
            ],
            [<C key="v">fed</C>, "A company's identity provider, or a social sign-in"],
            [<C key="v">email</C>, "An emailed link: a sign-in link or a confirmation"],
          ]}
        />
        <p className="article__text">
          <C>sso_org</C> is there only for a company sign-in: the organization whose identity
          provider it was. The values are RFC 8176's, but the claim isn't <C>amr</C>, which the
          OAuth layer keeps for itself.
        </p>
        <p className="article__text">
          To ask again before something sensitive, send <C>prompt=login</C> or <C>max_age</C>. A
          company sign-in then asks the company too: an OpenID Connect provider gets the same{" "}
          <C>prompt=login</C> and <C>max_age</C>, and a sign-in whose <C>auth_time</C> is older than
          you asked, or missing with <C>max_age</C>, is refused. A SAML provider can't be asked, so
          it may sign the person in from its own session.
        </p>
      </Section>

      <Section id="org-accounts" title="Manage its accounts">
        <p className="article__text">
          With <C>organizations:accounts</C>, the platform acts on an organization's managed
          accounts <strong>at once</strong>: the company's own admin decided, about accounts at
          domains the company proved. Unlike the{" "}
          <GuideLink id="security-management">management API's requests</GuideLink>, no server admin
          approves them. The person is emailed as when an admin does it, and each action is recorded
          with the organization and <C>X-Acting-User</C>.
        </p>
        <DataTable
          caption="Acting on managed accounts"
          head={["Call", "What it does"]}
          rows={[
            [<C key="c">GET /:id/accounts?page=</C>, "Its managed accounts, 50 a page"],
            [<C key="c">GET /:id/accounts/lookup?email=</C>, "One by email, or by ?id="],
            [
              <C key="c">POST /:id/accounts/sign-out</C>,
              "Signs them out everywhere and revokes their apps' tokens",
            ],
            [
              <C key="c">POST /:id/accounts/disable</C>,
              "Disables the account, until a date within a year or until enabled; not over someone else's disable (disabled_elsewhere)",
            ],
            [
              <C key="c">POST /:id/accounts/enable</C>,
              "Enables an account this organization disabled (disabled_elsewhere for any other)",
            ],
            [
              <C key="c">POST /:id/accounts/reset-two-factor</C>,
              "Turns two-factor off, removes their passkeys and signs them out everywhere, so they set it up again",
            ],
          ]}
        />
        <p className="article__text">
          Each takes <C>{'{"userId": "…"}'}</C>; a disable also <C>until</C> and a <C>reason</C> for
          the admins.
        </p>
      </Section>

      <Section id="org-directory" title="Directory sync">
        <p className="article__text">
          A company's identity provider can keep its people's accounts in step over SCIM 2.0: it
          creates them before their first sign-in, updates their names and emails, turns an account
          off when someone leaves, and pushes its groups. One connection per organization, reaching
          only the accounts it manages.
        </p>
        <Code
          language="dotenv"
          title=".env"
          label="Directory sync"
          code={
            "SCIM=true\nSCIM_TOKEN_SECRET=<at least 32 random characters, not BETTER_AUTH_SECRET>"
          }
        />
        <p className="article__text">
          The identity provider needs two things: the base URL, <C>/api/auth/scim/v2</C> on your
          server, and the organization's token. A token lasts a year, is stored only as a digest,
          and is shown once; making a new one stops the last at once. It's made in three places:
        </p>
        <ul className="article__list">
          <li>
            By the company's own admin, on the setup page a{" "}
            <a href="#org-setup-links">setup link</a> opens, once a domain is proven. A link offers
            this only when the platform's token that asked for it held{" "}
            <C>organizations:directory</C>: in the SDKs,{" "}
            <C>
              setupLink(id, {"{"} directorySync: true {"}"})
            </C>
            , <C>setup_link(id, directory_sync=True)</C> or{" "}
            <C>CreateSetupLinkAsync(id, directorySync: true)</C>.
          </li>
          <li>
            By the platform, with <C>organizations:directory</C>, through the calls below.
          </li>
          <li>By the server's admins on /admin/organizations, for support.</li>
        </ul>
        <Shot
          narrow
          src={directoryToken}
          alt="A dialog titled Initech's directory sync token: paste both into the identity provider's provisioning settings, the token works until 26 December 2027. The SCIM base URL and the token, each with a Copy button, and a warning to copy the token now, since only its digest is stored, then Done."
          caption="The token, shown once, with the base URL to paste beside it."
        />
        <Shot
          src={adminOrganizations}
          alt="The Organizations admin screen: the platform card, then two organizations from the platform. Hooli, with hooli.xyz not verified, End setup links and Make a token. Initech, with initech.com verified and a Directory sync, last used badge, End setup links, New token and Revoke token."
          caption="/admin/organizations: Initech's directory has used its token; Hooli has none yet."
        />
        <DataTable
          caption="Directory sync on the organization API"
          head={["Call", "What it does"]}
          rows={[
            [
              <C key="c">GET /:id/scim</C>,
              "The base URL, and the token in force: when it was made, when it ends, when it was last used (never the token)",
            ],
            [
              <C key="c">POST /:id/scim/token</C>,
              "Makes the token, or replaces it: { url, token, expiresAt }, the token this once",
            ],
            [<C key="c">POST /:id/scim/token/revoke</C>, "Revokes it: { revoked }"],
          ]}
        />
        <p className="article__text">What a directory may do, and what it may not:</p>
        <ul className="article__list">
          <li>
            It creates accounts only at the organization's proven domains (or below one), with the
            email confirmed. An account there that already exists is linked; any other address is
            refused, as is an admin's account.
          </li>
          <li>
            Deactivating someone (<C>active: false</C>, or a <C>DELETE</C>) disables the account:
            sign-in is refused, their sessions end with back-channel logout, and their apps&apos;
            tokens are revoked. They&apos;re emailed. Reactivating them enables it again, but only a
            disable the directory made: an admin&apos;s or the platform&apos;s stays.
          </li>
          <li>
            An account the directory made has no password: it signs in through the
            organization&apos;s company sign-in, or sets a password from a reset email where single
            sign-on isn&apos;t required.
          </li>
          <li>
            Every change is in the person&apos;s history as made by the company&apos;s directory.
          </li>
        </ul>
        <Subheading id="org-directory-providers">Okta and Entra ID</Subheading>
        <Steps>
          <Step title="Okta">
            <p className="article__text">
              In the app&apos;s General tab, turn on SCIM provisioning. In Provisioning,
              Integration: the connector base URL is the URL above, the unique identifier field is{" "}
              <C>userName</C>, and the authentication mode is HTTP Header with the token. In To App,
              turn on creating users, updating their attributes and deactivating them.
            </p>
          </Step>
          <Step title="Microsoft Entra ID">
            <p className="article__text">
              In the enterprise application, open Provisioning and choose Automatic. The Tenant URL
              is the URL above and the Secret Token is the token. Test the connection, save, assign
              the users and groups, and start provisioning.
            </p>
          </Step>
        </Steps>
        <Subheading id="org-directory-groups">Its groups, for your roles</Subheading>
        <p className="article__text">
          The groups a directory pushes are kept here and read by the platform, which decides what
          each means: the server never turns a group into a role. With <C>organizations:accounts</C>
          :
        </p>
        <DataTable
          caption="Reading an organization's directory groups"
          head={["Call", "What it answers"]}
          rows={[
            [
              <C key="c">GET /:id/groups?page=</C>,
              "Its groups by name, 50 a page: id, name, the identity provider's externalId, and how many members it pushed",
            ],
            [
              <C key="c">GET /:id/groups/:groupId/members?page=</C>,
              "The group, and its members as the account list shows them: managed accounts only, never an admin's",
            ],
            [
              <C key="c">GET /:id/accounts/:userId/groups</C>,
              "The groups one of its accounts is in",
            ],
          ]}
        />
      </Section>

      <Section id="org-nextidp" title="From nextidp">
        <p className="article__text">
          Each language's management client has the organization API as a group, with the platform's
          token kept and renewed for you:
        </p>
        <Code
          language="ts"
          title="Node.js"
          label="Organizations in Node.js"
          code={`import { management } from "nextidp/management";

const { organizations } = management(); // IDP_ISSUER, IDP_CLIENT_ID, IDP_CLIENT_SECRET
const acting = { actingUser: user.id };

await organizations.create({ id: org.id, name: org.name, domains: ["acme.com"] }, acting);
const { url } = await organizations.setupLink(org.id, acting);
await organizations.settings(org.id, { requireTwoFactor: true }, acting);
const { token } = await organizations.directoryToken(org.id, acting); // shown once
const { groups } = await organizations.groups(org.id);`}
        />
        <Code
          language="python"
          title="Python"
          label="Organizations in Python"
          code={`from nextidp.aio import Management

async with Management() as management:
    organizations = management.organizations
    await organizations.create(org.id, org.name, domains=["acme.com"], acting_user=user.id)
    link = await organizations.setup_link(org.id, acting_user=user.id)
    await organizations.settings(org.id, require_two_factor=True, acting_user=user.id)
    made = await organizations.directory_token(org.id, acting_user=user.id)  # shown once
    page = await organizations.groups(org.id)`}
        />
        <Code
          language="csharp"
          title=".NET"
          label="Organizations in .NET"
          code={`// builder.Services.AddNextIdp(builder.Configuration).AddManagement();
public sealed class Customers(INextIdpOrganizations organizations)
{
    public async Task OnboardAsync(Org org, string actingUser, CancellationToken ct)
    {
        await organizations.CreateAsync(new NewOrganization { Id = org.Id, Name = org.Name, Domains = ["acme.com"] }, actingUser, ct);
        var link = await organizations.CreateSetupLinkAsync(org.Id, actingUser, ct);
        await organizations.UpdateSettingsAsync(org.Id, new OrganizationSettings { RequireTwoFactor = true }, actingUser, ct);
        var made = await organizations.CreateDirectoryTokenAsync(org.Id, actingUser, ct); // shown once
        var groups = await organizations.ListGroupsAsync(org.Id, cancellationToken: ct);
    }
}`}
        />
        <Code
          language="go"
          title="Go"
          label="Organizations in Go"
          code={`mgmt, err := management.New(nextidp.ConfigFromEnv())
orgs := mgmt.Organizations()
me := management.ActingUser(user.ID)

_, err = orgs.Create(ctx, management.NewOrganization{ID: org.ID, Name: org.Name, Domains: []string{"acme.com"}}, me)
link, err := orgs.SetupLink(ctx, org.ID, me)
on := true
_, err = orgs.Settings(ctx, org.ID, management.Settings{RequireTwoFactor: &on}, me)
made, err := orgs.DirectoryToken(ctx, org.ID, me) // shown once
page, err := orgs.Groups(ctx, org.ID)`}
        />
        <p className="article__text">
          The sign-in side is a link in each:{" "}
          <DocsLink page="node" id="node-links">
            Node.js
          </DocsLink>
          ,{" "}
          <DocsLink page="python" id="python-links">
            Python
          </DocsLink>
          ,{" "}
          <DocsLink page="dotnet" id="dotnet-links">
            .NET
          </DocsLink>{" "}
          and{" "}
          <DocsLink page="go" id="go-links">
            Go
          </DocsLink>
          .
        </p>
      </Section>

      <Section id="org-admins" title="What the server's admins see">
        <p className="article__text">
          <C>/admin/organizations</C> lists every organization, ten a page, with its domains and
          whether they're proven, <strong>Requires single sign-on</strong> and{" "}
          <strong>Requires two-factor</strong> where set, and where it came from: the platform, or a
          provider an admin added on <GuideLink id="sso">/admin/sso</GuideLink>, which makes an
          organization of its own. Admins can remove a domain's claim, and choose the platform's
          client there. With directory sync on, each organization shows a Directory sync badge with
          its token's last use, and admins can make or revoke its token. Everything else about the
          platform's organizations is the platform's.
        </p>
        <Alert intent="info">
          <AlertTitle>No platform?</AlertTitle>
          <AlertDescription>
            Without the organization API, companies still sign in through their own identity
            provider: admins add each one on <C>/admin/sso</C>, as the{" "}
            <GuideLink id="sso">guide</GuideLink> shows.
          </AlertDescription>
        </Alert>
      </Section>
    </>
  );
}
