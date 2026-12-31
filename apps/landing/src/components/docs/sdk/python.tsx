import type { TableOfContentsItem } from "@nuvui/react";
import { repo } from "@/content/site";
import { Code } from "../../code/code";
import { Section, Subheading } from "../article/article";
import { C, DataTable, DocsLink, GuideLink } from "../content/content";
import { Step, Steps } from "../steps/steps";

const PYPI = "https://pypi.org/project/nextidp/";
const README = repo("tree/main/packages/nextidp-py#readme");

/** The page's headings, in order. */
export const pythonContents: TableOfContentsItem[] = [
  { id: "python-sign-in", title: "Sign people in" },
  { id: "python-fastapi", title: "FastAPI", depth: 2 },
  { id: "python-flask", title: "Flask", depth: 2 },
  { id: "python-links", title: "Sign-in links", depth: 2 },
  { id: "python-store", title: "Sessions in a store" },
  { id: "python-api", title: "Protect an API" },
  { id: "python-mcp", title: "An MCP server" },
  { id: "python-service", title: "Call an API as a service" },
  { id: "python-management", title: "The management API" },
  { id: "python-webhooks", title: "Webhooks" },
];

export function PythonGuide() {
  return (
    <>
      <Section id="python-sign-in" title="Sign people in">
        <p className="article__text">
          <a href={PYPI}>nextidp on PyPI</a> is the npm package for Python 3.11 or later: the same{" "}
          <C>IDP_*</C> settings, the same routes under <C>/auth</C>, and the same cookies and store
          records, so a Python app and a Node app with the same client ID share sessions.{" "}
          <C>nextidp.Idp</C> is synchronous, for Flask and other WSGI apps; <C>nextidp.aio.Idp</C>{" "}
          is the same API for asyncio. The{" "}
          <a href={repo("tree/main/apps/example-py")}>example Python app</a> is a whole FastAPI one.
        </p>
        <Steps>
          <Step title="Install it and register the app">
            <Code
              language="sh"
              title="Terminal"
              label="Installing nextidp for Python"
              code={`pip install "nextidp[fastapi]"   # or [flask], [mcp]
uv add "nextidp[fastapi]"        # in a uv project`}
            />
            <p className="article__text">
              In OIDC clients, register the app with the redirect URI{" "}
              <C>https://app.example.com/auth/callback</C> (
              <GuideLink id="register-app">Register an app</GuideLink>).
            </p>
          </Step>
          <Step title="Give it its settings">
            <Code
              language="dotenv"
              title=".env"
              label="nextidp's settings"
              code={`IDP_ISSUER=https://auth.example.com
IDP_CLIENT_ID=your-client-id
# Confidential clients only
IDP_CLIENT_SECRET=
IDP_APP_URL=https://app.example.com
# At least 32 characters: openssl rand -base64 32
IDP_SECRET=`}
            />
            <p className="article__text">
              Or pass them as keyword arguments: <C>Idp(issuer=..., client_id=...)</C>. They're
              checked on first use, and one error names everything wrong. An <C>http://</C> issuer
              needs a loopback host, or <C>allow_http=True</C>.
            </p>
          </Step>
        </Steps>

        <Subheading id="python-fastapi">FastAPI</Subheading>
        <Code
          language="python"
          title="app.py"
          label="Signing people in to a FastAPI app"
          code={`from typing import Annotated

from fastapi import Depends, FastAPI
from nextidp import Session
from nextidp.fastapi import Idp

idp = Idp()  # IDP_ISSUER, IDP_CLIENT_ID, IDP_APP_URL and IDP_SECRET
app = FastAPI(lifespan=idp.lifespan)
idp.install(app, sign_in=True)  # the routes, and the session on every other request


@app.get("/dashboard")
async def dashboard(session: Annotated[Session, Depends(idp.require_session)]):
    return {"hello": session.user.name}`}
        />

        <Subheading id="python-flask">Flask</Subheading>
        <Code
          language="python"
          title="app.py"
          label="Signing people in to a Flask app"
          code={`from flask import Flask
from nextidp.flask import Idp, current_session, require_session

app = Flask(__name__)
Idp(app, sign_in=True)


@app.get("/dashboard")
@require_session
def dashboard():
    return {"hello": current_session().user.name}`}
        />

        <Subheading id="python-links">Sign-in links, and signing out</Subheading>
        <Code
          language="html"
          title="A template"
          label="Sign-in links and the sign-out form"
          code={`<a href="/auth/login?returnTo=/dashboard">Sign in</a>
<a href="{{ idp.sign_in_path('/', ui_locales='nl', login_hint=email) }}">Inloggen</a>

<form method="post" action="/auth/logout">
  <button>Sign out</button>
  <button name="signOutOfIdp" value="true">Sign out of the auth server too</button>
</form>`}
        />
        <p className="article__text">
          The routes, the codes a failed sign-in lands with, and what <C>ui_locales</C> and{" "}
          <C>login_hint</C> do are the same in every language:{" "}
          <GuideLink id="nextidp-routes">Its routes, and when a sign-in fails</GuideLink>. An
          organization's sign-in (<C>sign_in_path("/", organization=org_id)</C>) and invitations (
          <C>prompt="create"</C>) are on{" "}
          <DocsLink page="organizations" id="org-sign-in">
            Organizations
          </DocsLink>
          .
        </p>
      </Section>

      <Section id="python-store" title="Sessions in a store, and back-channel logout">
        <p className="article__text">
          Sessions live in their encrypted cookie by default. With a store they live there instead,
          and <C>POST /auth/backchannel-logout</C> lets the auth server end them (
          <GuideLink id="nextidp-store">Sessions in a store</GuideLink>). <C>MemoryStore</C> is for
          one process, <C>RedisStore</C> takes a redis-py client, and any class with <C>get</C>,{" "}
          <C>set</C> and <C>delete</C> works.
        </p>
        <Code
          language="python"
          title="app.py"
          label="Sessions in Redis"
          code={`import redis.asyncio
from nextidp.aio import RedisStore
from nextidp.fastapi import Idp

idp = Idp(store=RedisStore(redis.asyncio.Redis()))

# Flask and other WSGI apps: RedisStore(redis.Redis()) from nextidp`}
        />
      </Section>

      <Section id="python-api" title="Protect an API">
        <p className="article__text">
          An API passes its <C>audience</C>, its own URI exactly as in <C>OAUTH_RESOURCES</C>, and
          each route names the scopes it needs. How tokens are checked, and how long a revoked one
          still works, is the same in every language (
          <GuideLink id="nextidp-api">How APIs check tokens</GuideLink>).
        </p>
        <Code
          language="python"
          title="FastAPI, or Flask"
          label="Protecting a Python API"
          code={`from typing import Annotated

from fastapi import FastAPI, Security
from nextidp import AccessToken
from nextidp.fastapi import Idp

idp = Idp(audience="https://api.example.com")
app = FastAPI(lifespan=idp.lifespan)
idp.install(app)


@app.get("/orders")
async def orders(
    token: Annotated[AccessToken, Security(idp.require_token, scopes=["orders:read"])],
):
    return list_orders(token.subject)


# Flask: Idp(app, audience=...), then @require_token(scopes=["orders:read"]) and current_token()`}
        />
      </Section>

      <Section id="python-mcp" title="An MCP server">
        <p className="article__text">
          With the MCP Python SDK, <C>nextidp.mcp</C> gives it a token verifier and the auth
          settings, so the server publishes its protected resource metadata and MCP clients find the
          auth server. Its tools call other APIs with <C>exchange_token</C>, never with the person's
          own token (<GuideLink id="nextidp-mcp">MCP servers</GuideLink>).
        </p>
        <Code
          language="python"
          title="mcp_server.py"
          label="An MCP server with the MCP Python SDK"
          code={`from mcp.server.auth.middleware.auth_context import get_access_token
from mcp.server.mcpserver import MCPServer
from nextidp import ResourceMetadata
from nextidp.aio import Idp
from nextidp.mcp import TokenVerifier, auth_settings

idp = Idp(
    audience="https://mcp.example.com/mcp",
    resource_metadata=ResourceMetadata(scopes=["orders:read"]),
)
server = MCPServer(
    "Orders",
    token_verifier=TokenVerifier(idp),
    auth=auth_settings(idp, required_scopes=["orders:read"]),
)


@server.tool()
async def list_orders() -> list[dict]:
    caller = get_access_token()
    token = await idp.exchange_token(caller.token, resource="https://orders.example.com")
    ...  # call the orders API with \`token\`, never \`caller.token\``}
        />
      </Section>

      <Section id="python-service" title="Call an API as a service">
        <p className="article__text">
          A service with a <strong>machine</strong> client gets tokens of its own, kept until a
          minute before they expire, per scopes and API. <C>service_token_auth</C> is an{" "}
          <C>httpx.Auth</C> that sends them to the API's origin only, and gets a new one when it
          answers 401.
        </p>
        <Code
          language="python"
          title="orders_client.py"
          label="Calling an API as a service from Python"
          code={`import httpx
from nextidp.aio import Idp

idp = Idp()  # IDP_ISSUER, IDP_CLIENT_ID, IDP_CLIENT_SECRET and IDP_RESOURCE

auth = idp.service_token_auth(scopes=["orders:read"])  # sent to IDP_RESOURCE's origin only
async with httpx.AsyncClient(auth=auth) as client:
    await client.get("https://orders.example.com/orders")`}
        />
      </Section>

      <Section id="python-management" title="The management API">
        <p className="article__text">
          A service that manages accounts from its own screens looks people up, and asks for them to
          be signed out, disabled or enabled. Nothing it asks for happens until an admin approves it
          (<GuideLink id="security-management">Services that manage accounts</GuideLink>). It needs{" "}
          <C>MANAGEMENT_API=true</C> on the server, and a confidential client with the management
          API and its scopes.
        </p>
        <Code
          language="python"
          title="accounts.py"
          label="The management API's client"
          code={`from nextidp.aio import Management  # nextidp.management.Management without asyncio

async with Management() as accounts:  # IDP_ISSUER, IDP_CLIENT_ID, IDP_CLIENT_SECRET
    user = await accounts.find_user(email="ada@example.com")  # None if none
    request = await accounts.disable(user.id, reason="Chargeback")  # pending

    later = await accounts.request(request.id)
    # approved, denied (later.note), expired, failed (later.problem) or still pending`}
        />
        <DataTable
          caption="The management client's methods"
          head={["Method", "What it does"]}
          rows={[
            [<C key="c">find_user(email=)</C>, "An account, at once, or None"],
            [<C key="c">sign_out(user_id)</C>, "Asks for a sign-out everywhere"],
            [<C key="c">disable(user_id, until=, reason=)</C>, "Asks for a disable"],
            [<C key="c">enable(user_id)</C>, "Asks for an enable"],
            [<C key="c">request(request_id)</C>, "One request as it stands"],
            [<C key="c">requests(since=, page=)</C>, "This service's requests, 50 a page"],
          ]}
        />
        <p className="article__text">
          For a platform with company customers, <C>Management().organizations</C> is the
          organization API, its directory sync included:
          <DocsLink page="organizations" id="org-nextidp">
            Organizations
          </DocsLink>
          . The <a href={README}>README</a> lists every setting and option.
        </p>
      </Section>

      <Section id="python-webhooks" title="Webhooks">
        <p className="article__text">
          FastAPI takes the event as a dependency, <C>idp.webhook_event</C>, with{" "}
          <C>idp.install(app)</C> answering a refusal; Flask has <C>@require_webhook</C> and{" "}
          <C>current_webhook()</C>, and a view that returns nothing answers 202. Both need{" "}
          <C>client_id</C>, the service&apos;s own.{" "}
          <C>idp.verify_webhook(body, content_type=...)</C> checks one yourself.
        </p>
        <p className="article__text">
          The events, what each carries, and the answers and retries are on
          <DocsLink page="webhooks">Webhooks</DocsLink>.
        </p>
      </Section>
    </>
  );
}
