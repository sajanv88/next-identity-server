import addOrigin from "@/content/docs/add-origin.png";
import adminActivity from "@/content/docs/admin-activity.png";
import adminOrigins from "@/content/docs/admin-origins.png";
import adminRequestApprove from "@/content/docs/admin-request-approve.png";
import adminRequestDeny from "@/content/docs/admin-request-deny.png";
import adminRequests from "@/content/docs/admin-requests.png";
import adminRequestsDecided from "@/content/docs/admin-requests-decided.png";
import adminUser from "@/content/docs/admin-user.png";
import clientPage from "@/content/docs/client-page.png";
import sessions from "@/content/docs/sessions.png";
import twoFactor from "@/content/docs/two-factor.png";
import { Code } from "../../code/code";
import { Section, Subheading } from "../article/article";
import { C, DataTable, DocsLink, GuideLink } from "../content/content";
import { Shot } from "../shot/shot";
import { Step, Steps } from "../steps/steps";

export function Security() {
  return (
    <Section id="security" title="Security">
      <p className="article__text">
        Most of it is on from the first start. A few settings are yours, because they depend on
        where the server runs.
      </p>
      <Subheading id="security-defaults">On by default</Subheading>
      <ul className="article__list">
        <li>
          PKCE (S256) on every sign-in; no implicit flow, no device flow, no self-registration.
        </li>
        <li>
          RS256 ID tokens that last 10 minutes, access tokens too; refresh tokens last 30 days and
          rotate on each use, and reusing a spent one revokes its whole family.
        </li>
        <li>Client secrets and pushed requests stored as hashes, not values.</li>
        <li>
          A nonce-based Content Security Policy on every page, <C>form-action &apos;self&apos;</C>,
          and the usual security headers.
        </li>
        <li>
          Rate limits per client IP on sign-in, sign-up, codes, tokens and every email (5 sign-ins a
          minute, 30 token requests a minute).
        </li>
        <li>
          Sign-up, password reset and sign-in links answer the same whether or not an account
          exists, and in the same time: emails are rendered and sent after the response.
        </li>
      </ul>
      <Subheading id="security-yours">Yours to set</Subheading>
      <DataTable
        caption="Security settings"
        head={["Setting", "Set it to"]}
        rows={[
          [
            <C key="s">BETTER_AUTH_SECRET</C>,
            "At least 32 random characters, from a secret store. It signs sessions and the requests carried between sign-in steps.",
          ],
          [
            <C key="u">BETTER_AUTH_URL</C>,
            "Your https origin, with no path: it's also the OIDC issuer. Production refuses http.",
          ],
          [
            <C key="o">TRUSTED_ORIGINS</C>,
            "The app origins that call the server, exactly, https in production. No wildcards. Admins can add more on the trusted origins screen, but never remove these.",
          ],
          [
            <C key="p">TRUSTED_PROXIES</C>,
            "Your proxy's or ingress pods' addresses (IPs or CIDRs). The client IP for rate limiting is the rightmost X-Forwarded-For hop that isn't one of them: left empty, every request seems to come from the proxy.",
          ],
          [
            <C key="c">COOKIE_DOMAIN</C>,
            "Only if apps on sibling subdomains should share the session cookie. Every subdomain then receives it, so only for apps you fully trust.",
          ],
          [
            <C key="t">TURNSTILE_SITE_KEY, TURNSTILE_SECRET_KEY</C>,
            "Optional: Cloudflare Turnstile on every form and the endpoints behind them. Both or neither.",
          ],
          [
            <C key="2">TWO_FACTOR_REQUIRED_FOR_ADMINS</C>,
            "Optional: true makes every admin set up two-factor before anything else, apps included.",
          ],
          [
            <C key="k">PASSKEYS</C>,
            "Optional: true lets people add passkeys and sign in with them. Needs https.",
          ],
          [
            <C key="r">PASSKEY_RP_ID</C>,
            "Optional: the domain passkeys belong to, the host of BETTER_AUTH_URL by default. Set it once: changing it stops every passkey working.",
          ],
          [
            <C key="p">ACCOUNT_PICKER</C>,
            "Optional: true lets a browser keep up to five accounts signed in, with an account picker for apps. Off by default.",
          ],
          [
            <C key="a">ACTIVITY_RETENTION_DAYS</C>,
            "Optional: how many days the activity log keeps sign-ins and token events, 1 to 365. 90 by default.",
          ],
        ]}
      />
      <Code language="sh" title="Terminal" label="A secret" code="openssl rand -base64 32" />
      <Subheading id="security-origins">Trusted origins</Subheading>
      <p className="article__text">
        A trusted origin is a site whose pages may send a person&apos;s browser to this
        server&apos;s sign-in endpoints with their cookies, and be where a sign-in, sign-out or
        emailed link returns to. An app that only signs in through OIDC doesn&apos;t need to be one:
        its redirect URIs are its client&apos;s, under OIDC clients.
      </p>
      <p className="article__text">
        Under <strong>Admin</strong>, <strong>Trusted origins</strong> lists the deployment&apos;s
        first, from <C>TRUSTED_ORIGINS</C>, locked: they change only with the deployment. Below them
        are the ones admins added, which any admin can remove. An added origin is the scheme, the
        host and a port, nothing more: no path, no wildcard, https in production, up to 100 of them,
        never this server&apos;s own. A change applies at once on the server that made it, and
        within 30 seconds on every other replica.
      </p>
      <Shot
        src={addOrigin}
        narrow
        alt="The Add origin dialog: an Origin field holding https://billing.localtest.me, a Label field holding Billing console, and Cancel and Add origin buttons."
        caption="Adding an origin. It's checked and written as the browser sends it: lowercase, with no default port."
      />
      <Shot
        src={adminOrigins}
        alt="The trusted origins page: a note on what trusting an origin allows, then a table with https://app.localtest.me and https://crm.localtest.me locked as from the deployment, each with a disabled Remove, and https://billing.localtest.me, labelled Billing console, added by the admin, with Remove. Each origin has a copy button."
        caption="The deployment's origins are shown but can't be removed here. Each origin has a button that copies it."
      />
      <Subheading id="security-users">What your users get</Subheading>
      <p className="article__text">
        Under <strong>My profile</strong>, everyone can change their password (which signs out their
        other devices), turn on two-factor authentication with any authenticator app and ten backup
        codes, add <GuideLink id="security-passkeys">passkeys</GuideLink> when they&apos;re on, and
        see and end their sessions.
      </p>
      <Shot
        src={twoFactor}
        narrow
        alt="Add this account to your app: a QR code, the setup key in groups of four, and six boxes for the code from the app, with a Turn on two-factor button."
        caption="Two-factor set-up, after the password: scan the code or type the key, then enter a code to turn it on."
      />
      <Shot
        src={sessions}
        alt="The Sessions page of My profile: where you're signed in, with this device marked and a Sign out everywhere button, beside tabs for Password, Two-factor and Sessions."
        caption="Every device the account is signed in on, ten to a page. Signing one out ends its session at once; apps with back-channel logout are told."
      />
      <Subheading id="security-passkeys">Passkeys</Subheading>
      <p className="article__text">
        With <C>PASSKEYS=true</C>, people add a passkey under <strong>My profile</strong> and then
        sign in with it instead of a password and a code: with the button under the sign-in form, or
        by picking it where the browser offers it in the email field. It works inside an app&apos;s
        sign-in too. The device checks a fingerprint, a face or a PIN first, so a passkey sign-in
        counts as two factors: it meets required two-factor, and apps see <C>auth_methods</C>{" "}
        <C>[&quot;pop&quot;, &quot;mfa&quot;]</C> in the ID token. Where a company requires single
        sign-on, a passkey is refused, as a password is.
      </p>
      <ul className="article__list">
        <li>
          Adding one asks for the password again and allows one passkey within five minutes, so a
          stolen session can&apos;t leave its thief a lasting way in. The person gets an email each
          time one is added. An account can have ten.
        </li>
        <li>
          A passkey belongs to this server&apos;s domain, the host of <C>BETTER_AUTH_URL</C> (or{" "}
          <C>PASSKEY_RP_ID</C>), and only this server&apos;s own pages can use it: a look-alike site
          can&apos;t. Changing the domain later stops every passkey working; people still have their
          password.
        </li>
        <li>
          A lost device: remove its passkey under <strong>My profile</strong>. An admin&apos;s
          two-factor reset removes all of them.
        </li>
        <li>
          Browsers allow passkeys only on https pages (and on <C>localhost</C>), with no certificate
          warning.
        </li>
      </ul>
      <Subheading id="security-accounts">Several accounts in a browser</Subheading>
      <p className="article__text">
        With <C>ACCOUNT_PICKER=true</C>, someone with a personal and a work account can keep both
        signed in, up to five, and switch between them from the account menu in the top bar. When an
        app signs them in and the browser has more than one account, they choose which one, as with
        Google or Microsoft. An app can also ask for that choice every time with{" "}
        <C>prompt=select_account</C>.
      </p>
      <ul className="article__list">
        <li>
          The picker stays away when the app asks for a silent sign-in (<C>prompt=none</C>), when
          its <C>login_hint</C> names the account already active, and when it asks for a fresh
          sign-in (<C>prompt=login</C> or <C>max_age</C>): then the person signs in again, and that
          is the choice.
        </li>
        <li>
          Sign out signs out of every account in the browser, and each app holding a session is told
          through back-channel logout. Removing one account from the picker signs out only that one.
        </li>
        <li>
          Only the active account&apos;s cookie goes to apps on <C>COOKIE_DOMAIN</C>. The others
          stay on this server&apos;s own host.
        </li>
        <li>
          Each switch is in the activity log, with the account switched from and the app it was for.
        </li>
      </ul>
      <Subheading id="security-admins">Managing people</Subheading>
      <p className="article__text">
        Admins find anyone under <strong>Users</strong>, by name, email or status, and open them to:
      </p>
      <ul className="article__list">
        <li>
          <strong>Disable</strong> the account, for a day, a week, a month or until enabled again.
          It can't sign in by any method, its sessions end, and every token its apps hold is
          revoked, offline access included.
        </li>
        <li>
          <strong>Sign them out everywhere</strong>, with the same revocation, for a lost laptop or
          someone leaving.
        </li>
        <li>
          <strong>Require two-factor</strong>: until it's on, every page and every app's sign-in
          sends them to set it up first. <strong>Reset</strong> it for a lost phone: their
          authenticator app, backup codes and passkeys all stop working, and they&apos;re signed out
          everywhere, so a lost device keeps no session.
        </li>
        <li>
          Make them an admin, or a user again, and <strong>delete</strong> the account once its
          email is typed, for a GDPR request.
        </li>
      </ul>
      <p className="article__text">
        The person gets an email when their account is disabled, enabled, deleted, or its two-factor
        is reset. Each change is kept in the account&apos;s history: what, when and by whom. No
        admin can do these to their own account.
      </p>
      <Shot
        src={adminUser}
        alt="Ada Lovelace's admin page: her name, email and status, when she joined and was last active, the devices she's signed in on and her two-factor. Below, where she's signed in (Safari on macOS and Chrome on Android) with Sign out everywhere; the apps with access, the CRM with offline access and Remove access; Manage the account, with rows for access, two-factor, a lost phone and her role; the danger zone with Delete; beside them the history of what admins changed; and at the bottom her recent activity."
        caption="One person's page under Users: where they're signed in, the apps with access, what can be changed, what admins already did, and their recent activity. Every action asks first."
      />
      <Subheading id="security-activity">Access and activity</Subheading>
      <p className="article__text">
        A person&apos;s page lists the <strong>apps with access</strong> to their account: each app
        they allowed, or that can still get tokens for them, with the scopes and APIs it holds.{" "}
        <strong>Remove access</strong> takes it away: the app must ask again before it signs them in
        or gets a token for them, the tokens it holds that this server stores stop working at once,
        and the person gets an email. Tokens it already has for an API aren&apos;t stored, so they
        last until they expire, at most the access token lifetime. An app&apos;s own page, from its
        name under <strong>OIDC clients</strong>, lists the <strong>people with access</strong> the
        same way.
      </p>
      <p className="article__text">
        <strong>Activity</strong>, under People, is what happened: sign-ins (and how: a password, a
        code, a passkey, a company&apos;s provider), failed sign-ins by their error code, sign-outs,
        consent given or refused, every token an app was issued and the API it&apos;s for, and the
        tokens it was refused for an API it isn&apos;t allowed, a code that no longer works or a
        scope it can&apos;t have. Filter by what happened, the person&apos;s email, the app&apos;s
        client ID, the outcome and the days. A person&apos;s page and an app&apos;s page show their
        latest twenty, with a link to all of it.
      </p>
      <Shot
        src={adminActivity}
        alt="The Activity page: filters for what happened, the person's email, the app's client ID, the outcome and a range of days, then 14 events with an Export to Excel button, and a table of them, newest first, with when and from which address, what happened and how, who, the app and its API, and the outcome. Among them, Ada Lovelace's token from the CRM by refresh, her sign-in with a password and an authenticator code, allowing the CRM, a failed sign-in at the password refused with INVALID_EMAIL_OR_PASSWORD, and the nightly jobs refused a token for the billing API with invalid_target."
        caption="What happened, newest first, with who, which app, which API, the outcome and the address."
      />
      <Shot
        src={clientPage}
        alt="The page of the Sajan's Org CRM client: its client ID, redirect URI, API and scope. Then People with access: Ada Lovelace, with offline access, and Margaret Hamilton, each with the API and scope they granted and Remove access. Then its recent activity: their sign-ins, consent and tokens, newest first."
        caption="An app's page: who has access to it, and its latest activity."
      />
      <ul className="article__list">
        <li>
          <strong>Export to Excel</strong> downloads what the filter shows as an .xlsx sheet, the
          newest 10,000 events: every page of it, not only the one on screen.
        </li>
        <li>
          Only ids, fixed words and the request&apos;s address are kept: no passwords, codes or
          tokens, and no email address typed at sign-in. A failed sign-in for an email that has an
          account is kept with that account.
        </li>
        <li>
          Events older than <C>ACTIVITY_RETENTION_DAYS</C> (90 by default) are deleted every hour.
          Each is written just after the response, so it never slows a sign-in or a token.
        </li>
      </ul>
      <Subheading id="security-management">Services that manage accounts</Subheading>
      <p className="article__text">
        A product built on this server can let its own operators look someone up, and ask to sign
        them out, disable or enable them, from its own screens. Its backend does it through the
        management API, with its own token.{" "}
        <strong>Nothing it asks for happens until an admin approves it</strong> under{" "}
        <strong>Requests</strong>, so a leaked service secret can file requests but can&apos;t
        change anyone&apos;s account.
      </p>
      <Steps>
        <Step title="Turn it on">
          <p className="article__text">
            The API is at <C>/api/auth/management</C> on your server, with two scopes:{" "}
            <C>management:users.read</C> to look accounts up, <C>management:users.manage</C> to ask
            for changes. Its tokens last 5 minutes unless <C>MANAGEMENT_TOKEN_LIFETIME</C> says
            less.
          </p>
          <Code
            language="dotenv"
            title=".env"
            label="The management API"
            code="MANAGEMENT_API=true"
          />
        </Step>
        <Step title="Give the service a client">
          <p className="article__text">
            A machine client with the API and its scopes, on <strong>OIDC clients</strong> or in the
            provisioning file. Only a machine client can have them: no sign-in can ask for them, so
            a person never holds such a token.
          </p>
          <Code
            language="json"
            title="clients.json"
            label="An operator console"
            code={`{
  "clients": [
    {
      "type": "machine",
      "name": "Operator console",
      "scopes": ["management:users.read", "management:users.manage"],
      "resources": ["https://auth.example.com/api/auth/management"]
    }
  ]
}`}
          />
        </Step>
        <Step title="Ask, then check back">
          <p className="article__text">
            The service gets a token with client credentials and that resource. A lookup answers at
            once; a change answers <C>202</C> with a request that waits for an admin.
          </p>
          <Code
            language="sh"
            title="Terminal"
            label="Asking to disable someone"
            code={`curl -X POST https://auth.example.com/api/auth/management/users/disable \\
  -H "authorization: Bearer $TOKEN" -H "content-type: application/json" \\
  -d '{ "userId": "…", "until": "2027-01-31T00:00:00Z", "reason": "Chargeback" }'

# 202 { "request": { "id": "…", "status": "pending", "expiresAt": "…" } }
curl https://auth.example.com/api/auth/management/requests/<id> \\
  -H "authorization: Bearer $TOKEN"`}
          />
        </Step>
      </Steps>
      <DataTable
        caption="The management API"
        head={["Call", "Scope", "Answer"]}
        rows={[
          [<C key="f">GET /users?email= or ?id=</C>, "read", "The account, at once"],
          [<C key="s">POST /users/sign-out</C>, "manage", "A request: sign out everywhere"],
          [
            <C key="d">POST /users/disable</C>,
            "manage",
            "A request: disable, until a date within a year or until enabled",
          ],
          [<C key="e">POST /users/enable</C>, "manage", "A request: enable again"],
          [<C key="r">GET /requests/&lt;id&gt;</C>, "manage", "How the service's request went"],
          [
            <C key="l">GET /requests?status=&amp;since=</C>,
            "manage",
            "The service's own requests, newest first: since keeps what was decided since then",
          ],
        ]}
      />
      <p className="article__text">
        <a href="#nextidp">nextidp</a> makes these calls for you, with the token, the scopes and the
        errors handled: <C>nextidp/management</C> in Node (with a NestJS provider) and{" "}
        <C>nextidp.management</C> in Python.
      </p>
      <Code
        language="ts"
        title="accounts.ts"
        label="With nextidp"
        code={`import { management } from "nextidp/management";

const accounts = management(); // IDP_ISSUER, IDP_CLIENT_ID, IDP_CLIENT_SECRET

const user = await accounts.findUser({ email: "alan@example.com" });
const request = await accounts.disable(user.id, { reason: "Chargeback" }); // pending

const later = await accounts.request(request.id); // approved, denied, expired, failed
const decided = await accounts.requests({ since: lastCheck }); // what changed since`}
      />
      <p className="article__text">
        A request is <C>pending</C> until an admin decides, then <C>approved</C> (and done),{" "}
        <C>denied</C> (with the admin&apos;s note, if any), <C>expired</C> after 7 days without a
        decision, or <C>failed</C> when something changed before it could be done. Under{" "}
        <strong>Requests</strong> admins see what&apos;s waiting, oldest first, with the
        service&apos;s name and reason; the navigation shows how many, and a person&apos;s page says
        when one is about them. Approving does exactly what the Users screen does, emails included,
        and the history names the admin who approved and that a service asked.
      </p>
      <Shot
        src={adminRequests}
        alt="The Requests screen under the admin navigation, whose Requests link shows 3 waiting. Three requests from Sajan's Org billing console, oldest first, each with Approve and Deny: disable Alan Turing until January 3, reason a chargeback on invoice 2041; sign out Ada Lovelace everywhere, reason a lost laptop reported to support; and enable Katherine Johnson, reason the invoice was paid. Each says when it was asked and when it expires."
        caption="What services asked for, waiting for an admin, oldest first."
      />
      <p className="article__text">
        <strong>Approve</strong> or <strong>Deny</strong> opens a dialog that says what will happen
        before anything does. Either takes an optional note: the service reads it with your
        decision, and the person never sees it.
      </p>
      <Shot
        src={adminRequestApprove}
        narrow
        alt="Approve this request? Disable Alan Turing until Jan 3, 2027. They're signed out everywhere now, apps lose access to their account, and they can't sign in until it's enabled; they get an email saying so. A Note field reads: Confirmed with finance: invoice 2041 was charged back. Below it, Cancel and Approve and disable."
        caption="Approving says what it does first. Approve and disable carries it out at once, with your session, as the Users screen would."
      />
      <Shot
        src={adminRequestDeny}
        narrow
        alt="Deny this request? Sign out Ada Lovelace everywhere. Nothing happens to the account. A Note field reads: Ada found the laptop, so there's no need to sign her out. Below it, Cancel and Deny request."
        caption="Denying leaves the account as it is. The note tells the service why."
      />
      <Shot
        src={adminRequestsDecided}
        alt="The Decided view of Requests. Sign out Ada Lovelace everywhere, Denied by Admin, with the note: Ada found the laptop, so there's no need to sign her out. Disable Alan Turing until Jan 3, 2027, Approved by Admin, with the note: Confirmed with finance: invoice 2041 was charged back. The Waiting tab and the Requests link show 1 left."
        caption="Decided requests, newest first: what came of each, who decided and when, and the note the service sees."
      />
      <ul className="article__list">
        <li>
          Every admin who can sign in gets an email when a request arrives, with what was asked, the
          reason and a link to <strong>Requests</strong>. A service filing several at once sends
          one: its next requests within five minutes are on the same screen.
        </li>
        <li>Admin accounts are refused: only another admin manages them, here.</li>
        <li>
          A service can only ask to enable an account a service&apos;s request disabled. One an
          admin disabled stays so until an admin enables it.
        </li>
        <li>
          Asking again for the same change returns the waiting request, and a service has at most
          100 waiting.
        </li>
      </ul>
      <Subheading id="security-webhooks">Webhooks</Subheading>
      <p className="article__text">
        Your services can be told when someone signs up, is disabled or deleted, signs out
        everywhere, or loses an app&apos;s access, and when an OIDC client or a trusted origin
        changes. An admin turns webhooks on and adds one for a service on <C>/admin/webhooks</C>.
        Each event is a token signed with this server&apos;s keys and addressed to that service, so
        there&apos;s no secret to share, and one that isn&apos;t delivered is tried again 15
        minutes, 1 hour and 8 hours later before the admins hear of it. See{" "}
        <DocsLink page="webhooks">Webhooks</DocsLink>.
      </p>
    </Section>
  );
}
