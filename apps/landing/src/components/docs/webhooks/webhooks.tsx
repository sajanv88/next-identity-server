import type { TableOfContentsItem } from "@nuvui/react";
import addWebhook from "@/content/docs/add-webhook.png";
import adminWebhooks from "@/content/docs/admin-webhooks.png";
import webhookPage from "@/content/docs/webhook-page.png";
import { Code } from "../../code/code";
import { Section, Subheading } from "../article/article";
import { C, DataTable, DocsLink, GuideLink } from "../content/content";
import { Shot } from "../shot/shot";
import { Step, Steps } from "../steps/steps";

/** The page's headings, in order. */
export const webhooksContents: TableOfContentsItem[] = [
  { id: "wh-model", title: "How it works" },
  { id: "wh-add", title: "Add a webhook" },
  { id: "wh-events", title: "The events" },
  { id: "wh-token", title: "What arrives", depth: 2 },
  { id: "wh-receive", title: "Receive them with nextidp" },
  { id: "wh-answers", title: "Answers and retries" },
  { id: "wh-deliveries", title: "Deliveries" },
  { id: "wh-by-hand", title: "Without nextidp" },
];

const user = <C key="u">user_id</C>;
const actor = "who acted: actor_user_id or actor_client_id, and organization_id";

export function WebhooksGuide() {
  return (
    <>
      <Section id="wh-model" title="How it works">
        <p className="article__text">
          A webhook tells one of your services when something happens on the auth server: someone
          signs up, is disabled or deleted, an app loses its access to someone, an OIDC client or a
          trusted origin changes. Each event is a Security Event Token (RFC 8417): a JWT signed with
          the server&apos;s own keys, posted to the service&apos;s URL as RFC 8935 describes.
        </p>
        <p className="article__text">
          A webhook belongs to a service, a client with client credentials that the admins made, and
          every token is addressed to that service&apos;s client ID. There&apos;s no shared secret
          to copy or rotate: the service checks each token against the server&apos;s <C>/jwks</C>,
          as it checks access tokens.
        </p>
      </Section>

      <Section id="wh-add" title="Add a webhook">
        <Steps>
          <Step title="Make the service">
            <p className="article__text">
              On <C>/admin/clients</C>, a <strong>Service</strong> for the app that receives the
              events, or one you already have (see{" "}
              <GuideLink id="register-app">registering an app</GuideLink>). Its client ID is what
              nextidp checks each token&apos;s audience against.
            </p>
          </Step>
          <Step title="Turn webhooks on">
            <p className="article__text">
              Webhooks are off until an admin turns on <strong>Send webhooks</strong> at the top of{" "}
              <C>/admin/webhooks</C>. While they&apos;re off nothing is sent and no events are kept
              for later. There&apos;s no setting for it in the deployment.
            </p>
          </Step>
          <Step title="Add it">
            <p className="article__text">
              <strong>Add webhook</strong>: the service, its URL (https on a public address;
              redirects aren&apos;t followed), whether account events carry the person&apos;s email,
              its verification and their name, and the events. <strong>Payload</strong> beside each
              event shows what the service would get. The server sends a verification event at once
              and saves the webhook only when the URL answers it with a 2xx, so put the receiving
              route in place first.
            </p>
            <p className="article__text">
              A service for one customer company needs only its people.{" "}
              <strong>Only accounts at chosen organizations</strong> limits the account events (
              <C>user.*</C> and <C>access.removed</C>) to people those organizations manage: an
              email at one of their verified domains, never a server admin. Events about apps and
              trusted origins are sent as before.
            </p>
          </Step>
        </Steps>
        <Shot
          src={adminWebhooks}
          alt="The Webhooks admin screen: Send webhooks switched on, and one endpoint, https://billing.example.com/identity-events, for Sajan's Org billing console, with 4 events and Personal data, last delivered on 30 December 2026, and On."
          caption="/admin/webhooks: the switch for every webhook, then each one and how it's doing."
        />
        <Shot
          narrow
          src={addWebhook}
          alt="The Add a webhook dialog: the service Nightly jobs, the URL https://jobs.example.com/identity-events, Include personal data unchecked, and the events in groups, with An account was disabled and An account was deleted checked and the payload of user.deleted open, showing the token's claims."
          caption="Add webhook, with the payload of one event open."
        />
      </Section>

      <Section id="wh-events" title="The events">
        <p className="article__text">
          A payload holds ids and fixed words, never a reason an admin typed. Every event has{" "}
          <C>occurred_at</C>. With <strong>Include personal data</strong>, the account events also
          carry <C>email</C>, <C>email_verified</C> and <C>name</C>, as they were when the event
          happened.
        </p>
        <DataTable
          caption="Webhook events"
          head={["Event", "When", "Payload"]}
          rows={[
            [
              <C key="e">user.created</C>,
              "An account was made",
              <>
                {user}, <C>via</C>: sign_up, social, company or directory
              </>,
            ],
            [
              <C key="e">user.updated</C>,
              "The company's directory changed the email or name, an email was confirmed, or an admin changed the role",
              <>
                {user}, <C>changed</C> (<C>email</C>, <C>name</C>, <C>email_verified</C>,{" "}
                <C>role</C>), <C>role</C> when it changed, <C>by_directory</C>, {actor}
              </>,
            ],
            [
              <C key="e">user.signed_in</C>,
              "Someone signed in (after their second factor)",
              <>
                {user}, <C>auth_methods</C>
              </>,
            ],
            [
              <C key="e">user.signed_out_everywhere</C>,
              "Every session of theirs was ended, or every app lost their tokens (initiating_entity policy: a company sign-in turned off, or an organization's rules tightened)",
              <>
                {user}, <C>initiating_entity</C>, {actor}
              </>,
            ],
            [
              <C key="e">user.disabled</C>,
              "An admin, the platform or the company's directory disabled the account",
              <>
                {user}, <C>until</C>, <C>by_directory</C>, {actor}
              </>,
            ],
            [
              <C key="e">user.enabled</C>,
              "It was enabled again, or a timed disable ran out (expired, dated when it ended)",
              <>
                {user}, <C>by_directory</C>, <C>expired</C>, {actor}
              </>,
            ],
            [
              <C key="e">user.deleted</C>,
              "The account was deleted",
              <>
                {user}, {actor}
              </>,
            ],
            [
              <C key="e">user.credential_changed</C>,
              "A password, passkey or two-factor was set, changed or removed",
              <>
                {user}, <C>credential_type</C>, <C>change_type</C>, <C>initiating_entity</C>
              </>,
            ],
            [
              <C key="e">access.removed</C>,
              "An admin removed an app's access to someone",
              <>
                {user}, <C>client_id</C>, {actor}
              </>,
            ],
            [
              <>
                <C>client.created</C>, <C>updated</C>, <C>disabled</C>, <C>enabled</C>,{" "}
                <C>deleted</C>
              </>,
              "An OIDC client changed, including ones that registered themselves",
              <>
                <C>client_id</C>, on created <C>kind</C> and <C>origin</C>, {actor}
              </>,
            ],
            [
              <>
                <C>trusted_origin.added</C>, <C>removed</C>
              </>,
              "An admin added or removed a trusted origin",
              <>
                <C>origin</C>, {actor}
              </>,
            ],
          ]}
        />

        <Subheading id="wh-token">What arrives</Subheading>
        <p className="article__text">
          A <C>POST</C> with <C>Content-Type: application/secevent+jwt</C> and the token as the
          body, its header <C>typ</C> <C>secevent+jwt</C>. The claims of a <C>user.created</C>:
        </p>
        <Code
          language="json"
          title="The token's claims"
          label="A user.created event's claims"
          code={`{
  "iss": "https://auth.example.com",
  "aud": "billing-console",
  "jti": "846982ef-9462-48f0-9f61-c0e9a19faa46",
  "iat": 1798545600,
  "events": {
    "https://auth.example.com/events/user.created": {
      "user_id": "5b1c2f9e-3d4a-4e6b-9f10-2a7c8d9e0f12",
      "via": "sign_up",
      "occurred_at": "2026-12-29T12:00:00.000Z"
    }
  }
}`}
        />
        <p className="article__text">
          Where Shared Signals has the same event, the token names it by that event&apos;s URI and
          adds its <C>subject</C> and <C>event_timestamp</C>, so a receiver that speaks CAEP or RISC
          understands it: <C>user.disabled</C>, <C>user.enabled</C> and <C>user.deleted</C> are
          RISC&apos;s account-disabled, account-enabled and account-purged, and{" "}
          <C>user.signed_out_everywhere</C> and <C>user.credential_changed</C> CAEP&apos;s
          session-revoked and credential-change. nextidp maps them back to the names above.
        </p>
      </Section>

      <Section id="wh-receive" title="Receive them with nextidp">
        <p className="article__text">
          nextidp checks the token and hands your code the event. It needs the issuer and the
          service&apos;s client ID (<C>IDP_ISSUER</C>, <C>IDP_CLIENT_ID</C>); no secret.
        </p>
        <Code
          language="ts"
          title="Node.js"
          label="Webhooks in Node.js"
          code={`// Next.js: app/identity-events/route.ts
export const POST = auth.webhook(async (event) => {
  if (event.type === "user.deleted") await removeCustomer(String(event.payload.user_id));
});

app.post("/identity-events", auth.webhook(handler)); // Express, Hono
await app.register(auth.webhook("/identity-events", handler)); // Fastify`}
        />
        <Code
          language="python"
          title="Python"
          label="Webhooks in Python"
          code={`# FastAPI, with idp.install(app)
@app.post("/identity-events", status_code=202)
async def identity_events(event: Annotated[WebhookEvent, Depends(idp.webhook_event)]) -> None:
    if event.type == "user.deleted":
        await remove_customer(event.payload["user_id"])`}
        />
        <Code
          language="csharp"
          title=".NET"
          label="Webhooks in .NET"
          code={`builder.Services.AddNextIdp(builder.Configuration).AddWebhooks();

app.MapNextIdpWebhook("/identity-events", async (webhook, context) =>
{
    if (webhook.Type == "user.deleted")
        await RemoveCustomerAsync(webhook.Payload.GetProperty("user_id").GetString()!);
});`}
        />
        <Code
          language="go"
          title="Go"
          label="Webhooks in Go"
          code={`handle := func(ctx context.Context, event *nextidp.WebhookEvent) error {
	if event.Type == "user.deleted" {
		return removeCustomer(ctx, event.Payload["user_id"].(string))
	}
	return nil
}

router.Post("/identity-events", idp.Webhook(handle).ServeHTTP) // chi or net/http
app.Post("/identity-events", fiberidp.Webhook(idp, handle))   // Fiber v3`}
        />
        <p className="article__text">
          NestJS, Flask and checking one yourself are on each language&apos;s page:{" "}
          <DocsLink page="node" id="node-webhooks">
            Node.js
          </DocsLink>
          ,{" "}
          <DocsLink page="python" id="python-webhooks">
            Python
          </DocsLink>
          ,{" "}
          <DocsLink page="dotnet" id="dotnet-webhooks">
            .NET
          </DocsLink>{" "}
          and{" "}
          <DocsLink page="go" id="go-webhooks">
            Go
          </DocsLink>
          . The route takes no bearer token, so leave it out of anything that requires one.
        </p>
      </Section>

      <Section id="wh-answers" title="Answers and retries">
        <DataTable
          caption="What the server does with each answer"
          head={["The service answers", "The delivery"]}
          rows={[
            ["Any 2xx", "Delivered"],
            [
              <>
                400 with <C>err</C> <C>invalid_key</C>, a 408, 429 or 5xx, no answer, or none within
                10 seconds
              </>,
              "Tried again 15 minutes, 1 hour and 8 hours after the attempt before, then failed",
            ],
            ["Anything else, such as 400 with another err, or a redirect", "Refused at once"],
          ]}
        />
        <p className="article__text">
          nextidp answers 202 once your handler returns, RFC 8935&apos;s 400 with <C>err</C> (
          <C>invalid_request</C>, <C>invalid_key</C>, <C>invalid_issuer</C>, <C>invalid_audience</C>
          , <C>authentication_failed</C>) for a token that doesn&apos;t check out, 503 while the
          server&apos;s keys can&apos;t be fetched, and 500 when your handler fails, so the last two
          are tried again.
        </p>
        <p className="article__text">
          Delivery is at least once from the moment an event is stored. What an admin, the platform
          or the company&apos;s directory does is stored before the server answers them; a
          person&apos;s own sign-ins and changes are stored just after, so a server that stops in
          that moment loses the event. An event can arrive twice, with the same <C>jti</C> every
          time: keep the ones you&apos;ve handled for a day when a repeat would matter.
        </p>
        <p className="article__text">
          Events can also arrive out of order, since a retry comes after later events: a{" "}
          <C>user.disabled</C> retried at 15 minutes lands after the <C>user.enabled</C> that
          followed it. Compare each event&apos;s <C>occurred_at</C> with the last you handled for
          that account, and ignore an older one. When a delivery fails or is refused, every admin
          gets an email, at most one an hour for each webhook.
        </p>
      </Section>

      <Section id="wh-deliveries" title="Deliveries">
        <p className="article__text">
          A webhook&apos;s page lists what was sent to it over the last 30 days: the event, when,
          the attempts, the last answer and whether it was delivered. <strong>Resend</strong> sends
          one again with the same <C>jti</C>; <strong>Send a test event</strong> sends a
          verification event, even while webhooks are off, but not while its service is disabled.
          Edit changes the events, the organizations and personal data; turning personal data off
          also takes it out of deliveries still waiting. A webhook can be turned off or deleted, and
          deleting the service deletes its webhooks.
        </p>
        <Shot
          src={webhookPage}
          alt="The page of the webhook https://billing.example.com/identity-events: the service, its four events, personal data included, last delivered, buttons Send a test event, Edit, Turn off and Delete, then five deliveries, newest first: four Delivered with the answer 202, and a user.deleted Refused with 400."
          caption="A webhook's page: its deliveries, each with Resend."
        />
      </Section>

      <Section id="wh-by-hand" title="Without nextidp">
        <p className="article__text">
          Any JWT library does it. Find <C>jwks_uri</C> in <C>/.well-known/openid-configuration</C>,
          then check, in order:
        </p>
        <ol className="article__list">
          <li>
            The content type is <C>application/secevent+jwt</C>.
          </li>
          <li>
            The signature, with the key named by <C>kid</C>, and an algorithm you expect (the server
            signs with RS256 by default); refetch the keys once for a <C>kid</C> you don&apos;t
            know.
          </li>
          <li>
            <C>typ</C> is <C>secevent+jwt</C>, <C>iss</C> is the issuer, and <C>aud</C> is your
            service&apos;s client ID.
          </li>
          <li>
            <C>jti</C> is there, and <C>iat</C> isn&apos;t in the future or more than a few minutes
            old. There&apos;s no <C>exp</C>.
          </li>
          <li>
            <C>events</C> has one member: its key is the event&apos;s URI, its value the payload.
          </li>
        </ol>
        <p className="article__text">
          Answer 202 for one you accept, and 400 with <C>{`{ "err": "…", "description": "…" }`}</C>{" "}
          for one you don&apos;t.
        </p>
      </Section>
    </>
  );
}
