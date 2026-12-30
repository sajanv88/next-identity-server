# nextidp for Python

Sign-in for Python web apps, and OAuth for APIs, MCP servers and services, against [Next-Identity Server](https://github.com/sajanv88/next-identity-server) or any OpenID provider:

- **Sign-in** with the authorization code flow and PKCE. The session lives in an encrypted cookie, or in a store such as Redis. Tokens are refreshed before they expire, and sign-out can end the session at the auth server too.
- **Access token checks.** A JWT is checked against the issuer's keys and an opaque token by introspection, then its scopes, with RFC 6750's 401 and 403 challenges. A JWT is checked locally, with no call to the auth server per request.
- **Protected resource metadata** (RFC 9728), so MCP clients find the auth server on their own.
- **Token exchange** (RFC 8693), so an MCP server calls the next API as the person instead of passing their token on.
- **Service tokens** (client credentials), with an httpx auth that sends them to your API only.

It comes with adapters for FastAPI, Flask and the MCP Python SDK. The same features are in [`nextidp` on npm](https://www.npmjs.com/package/nextidp), and the two share their cookie and store format, so a Python app and a Node app can share sessions.

```sh
pip install "nextidp[fastapi]"   # or [flask], [mcp]
```

Python 3.11 or newer. `nextidp.Idp` is synchronous, for Flask and other WSGI apps. `nextidp.aio.Idp` is the same API for asyncio.

## Signing people in

Register the app on the auth server with the redirect URI `<app_url>/auth/callback`, then:

### FastAPI

```python
from typing import Annotated

from fastapi import Depends, FastAPI
from nextidp import Session
from nextidp.fastapi import Idp

idp = Idp(app_url="https://app.example.com")  # IDP_ISSUER, IDP_CLIENT_ID, IDP_SECRET
app = FastAPI(lifespan=idp.lifespan)
idp.install(app, sign_in=True)


@app.get("/me")
async def me(session: Annotated[Session, Depends(idp.require_session)]):
    return {"name": session.user.name}
```

### Flask

```python
from flask import Flask
from nextidp.flask import Idp, current_session, require_session

app = Flask(__name__)
Idp(app, sign_in=True, app_url="https://app.example.com")


@app.get("/me")
@require_session
def me():
    return {"name": current_session().user.name}
```

With `sign_in=True`, nextidp answers its routes under `/auth`:
- `GET /auth/login?returnTo=/somewhere` starts a sign-in. `idp.sign_in_path("/somewhere")` builds the link. `login_hint=ada@acme.com` names who is signing in, when the app already knows: Next-Identity Server sends someone whose company signs them in (single sign-on) straight to the company's sign-in page. `idp.sign_in_path("/", login_hint=email)` adds it. `prompt` passes on `login`, `consent`, `select_account` and `create` (sign-up first, for an invitation: `idp.sign_in_path("/", prompt="create", login_hint=email)`). `ui_locales=nl` asks for sign-in in that language (several, best first, separated by spaces): up to 10 tags shaped like `nl` or `nl-BE`, else none. `idp.sign_in_path("/", ui_locales="nl")` adds it, from a string or a list. `organization=<id>` names the organization someone is signing in to, by your platform's id for it: the sign-in page shows its name and its company sign-in first. Only a UUID is passed on. `idp.sign_in_path("/", organization=org.id)` adds it. Each is pushed with PAR too.
- `GET /auth/callback` finishes it.
- `POST /auth/logout` signs out. A form field `signOutOfIdp=true` also signs out of the auth server.
- `POST /auth/refresh` refreshes the session.

Every other request gets its session read, and refreshed when its access token is about to expire. A signed-out GET to a route that requires a session is sent to sign in; any other request gets a 401. A failed sign-in lands on `error_path` with `?error=access_denied`, `expired`, `state_mismatch`, `token_failed`, `invalid_id_token` or `refresh_failed`.

`session.access_token` calls APIs as the person; the refresh token never leaves nextidp. Other frameworks can use `idp.handle(WebRequest(...))` for the routes, and `idp.refresh_if_needed(cookie_header)` for each request's session.

### Sessions in a store

```python
import redis.asyncio
from nextidp.aio import RedisStore
from nextidp.fastapi import Idp

idp = Idp(app_url="https://app.example.com", store=RedisStore(redis.asyncio.Redis()))
```

With a store, the cookie holds only a sealed reference, and the store holds the session, encrypted too. Sign-out ends the session even for a copy of the old cookie. Every instance of the app shares the sessions, and so does an app on the npm package with the same client ID. With `nextidp.Idp`, pass `RedisStore(redis.Redis())`; `MemoryStore()` is for one process.

A store also turns on back-channel logout. Register `<app_url>/auth/backchannel-logout` as the client's back-channel logout URI, and when the auth server ends a session, the app's sessions from it end too.

## APIs

### FastAPI

```python
from typing import Annotated

from fastapi import FastAPI, Security
from nextidp import AccessToken
from nextidp.fastapi import Idp

idp = Idp(audience="https://api.example.com")  # issuer from IDP_ISSUER
app = FastAPI(lifespan=idp.lifespan)
idp.install(app)


@app.get("/orders")
async def orders(
    token: Annotated[AccessToken, Security(idp.require_token, scopes=["orders:read"])],
):
    return list_orders(token.subject)
```

Every `Security(idp.require_token, scopes=[...])` checks its own scopes, so a router's dependencies and a route's parameter are both enforced. A refused token gets a 401 or 403 with its `WWW-Authenticate` challenge. `install` gives the response RFC 6750's JSON body and serves the metadata. A token that can't be checked right now, for example while the auth server is down, gets a 503, never a pass.

A JWT is checked locally, against the issuer's published keys: signature, `typ` at+jwt, issuer, audience and expiry, with no call to the auth server per request. The keys are fetched once and kept ten minutes; a token signed with a key nextidp doesn't know yet makes it fetch them again, at most once a minute, so a rotated key is picked up at once. An opaque token can only be checked by introspection, with the API's own `client_id` and `client_secret`; each answer is kept a minute at most, so a revoked token is refused within a minute. For APIs, prefer JWTs: have the apps ask for tokens with `resource`.

### Flask

```python
from flask import Flask
from nextidp.flask import Idp, current_token, require_token

app = Flask(__name__)
Idp(app, audience="https://api.example.com")


@app.get("/orders")
@require_token(scopes=["orders:read"])
def orders():
    return list_orders(current_token().subject)
```

## MCP servers

```python
from mcp.server.auth.middleware.auth_context import get_access_token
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
    caller = get_access_token()  # the token the MCP client sent
    token = await idp.exchange_token(caller.token, resource="https://orders.example.com")
    ...  # call the orders API with `token`, never `caller.token`
```

The SDK answers a caller without a token with a 401 naming the metadata, and serves the metadata itself. With FastAPI or Flask instead of the SDK's server, set `resource_metadata` and the adapters do both.

Each MCP request is checked locally, like any API call, so a tool call costs no round trip to the auth server. `exchange_token` keeps each exchanged token until a minute before it expires, and never past the token it came from, per token, API and scopes; calls at the same time share one request, and a refusal isn't kept. An MCP client sends the same token until it expires, so a burst of tool calls costs one exchange.

## Calling other APIs

```python
import httpx
from nextidp.aio import Idp

idp = Idp()  # IDP_ISSUER, IDP_CLIENT_ID, IDP_CLIENT_SECRET, IDP_RESOURCE

token = await idp.service_token(scopes=["orders:read"])

async with httpx.AsyncClient(auth=idp.service_token_auth(scopes=["orders:read"])) as client:
    await client.get("https://orders.example.com/orders")
```

Tokens are kept until a minute before they expire, and calls made at the same time share one request. `service_token_auth` sends the token only to `origins`, by default the origin of `resource`. When the API answers 401, it asks for a new token and sends the request once more. `exchange_token(subject_token, resource=...)` keeps each exchanged token for no longer than the token it came from.

## Receiving webhooks

Next-Identity Server can tell a service when someone signs up, is disabled or deleted, signs out everywhere, or when an app or a trusted origin changes. An admin adds the webhook on `/admin/webhooks`, for one of the services they made. Each event is a Security Event Token (RFC 8417) posted to its URL (RFC 8935), signed with the server's keys and addressed to that service's client ID, so nextidp checks it with the issuer's keys and no shared secret. It needs `issuer` and `client_id` (`IDP_ISSUER`, `IDP_CLIENT_ID`).

FastAPI, with `idp.install(app)` (which answers a refusal):

```python
@app.post("/identity-events", status_code=202)
async def identity_events(event: Annotated[WebhookEvent, Depends(idp.webhook_event)]) -> None:
    if event.type == "user.deleted":
        await remove_customer(event.payload["user_id"])
```

Flask:

```python
from nextidp.flask import current_webhook, require_webhook


@app.post("/identity-events")
@require_webhook
def identity_events():
    event = current_webhook()  # a view that returns nothing answers 202
```

Each one is checked: the content type `application/secevent+jwt`, `typ` secevent+jwt, the issuer's signature, `iss`, `aud` the client ID, a `jti`, and `iat` no older than 5 minutes. `event.type` is `user.created`, `user.updated`, `user.signed_in`, `user.signed_out_everywhere`, `user.disabled`, `user.enabled`, `user.deleted`, `user.credential_changed`, `access.removed`, `client.created`, `client.updated`, `client.disabled`, `client.enabled`, `client.deleted`, `trusted_origin.added`, `trusted_origin.removed`, or `verification` (sent when the webhook is added, and by its Send a test event). `event.payload` holds ids and fixed words, and `email`, `email_verified` and `name` on account events when the webhook includes personal data.

A webhook that doesn't check out gets RFC 8935's 400 with `err` (`invalid_request`, `invalid_key`, `invalid_issuer`, `invalid_audience`, `authentication_failed`), and the server doesn't send it again, except for `invalid_key`. When the issuer's keys can't be fetched the answer is 503, and when your route raises 500: the server tries again 15 minutes, 1 hour and 8 hours later. A webhook can arrive twice with the same `jti`, so keep the ones you've handled for a day if a repeat matters. Events can also arrive out of order, since a retry comes after later events: compare each one's `occurred_at` (in the payload) with the last you handled for that account, and ignore an older one.

To check one yourself, `idp.verify_webhook(body, content_type=..., max_age=300)` returns the `WebhookEvent` or raises `IdpError` `invalid_webhook` (its `webhook_error` is the `err`), and `webhook_error_answer(error)` gives the status, headers and body to answer with.

## Managing accounts (Next-Identity Server)

`nextidp.management` is a service's side of Next-Identity Server's management API, for a product whose operators manage accounts from its own screens. It's that server's own API, on only with `MANAGEMENT_API=true` there. A lookup answers at once; a sign-out, a disable or an enable **waits for an admin's approval**, so what comes back is a request to check on.

The service needs a confidential client with the management API and its scopes (`management:users.read` to look up, `management:users.manage` to ask and check), and runs on the server, with the client secret in its settings.

```python
from datetime import UTC, datetime

from nextidp.aio import Management  # nextidp.management.Management without asyncio

async with Management() as accounts:  # IDP_ISSUER, IDP_CLIENT_ID, IDP_CLIENT_SECRET
    user = await accounts.find_user(email="ada@example.com")  # or user_id=; None if none
    request = await accounts.disable(
        user.id, until=datetime(2027, 1, 31, tzinfo=UTC), reason="Chargeback"
    )
    # request.status == "pending": store request.id

    later = await accounts.request(request.id)
    # approved (done), denied (later.note), expired, failed (later.problem) or pending

    page = await accounts.requests(since=last_check)  # decided since then, newest first
```

| Method | Scope | Returns |
|---|---|---|
| `find_user(email=)`, `find_user(user_id=)` | read | `ManagedUser`, or None |
| `sign_out(user_id)` | manage | A `ManagedRequest`: sign out everywhere |
| `disable(user_id, until=, reason=)` | manage | A `ManagedRequest`: disable, until an aware `datetime` within a year or until enabled |
| `enable(user_id)` | manage | A `ManagedRequest`: enable again |
| `request(request_id)` | manage | The `ManagedRequest` as it stands now, or None |
| `requests(status=, user_id=, since=, page=)` | manage | `ManagedRequestPage`: `requests`, `page`, `page_count`, `total`; 50 a page |

Dates are aware `datetime`s. A refusal raises `nextidp.management.ManagementError` (an `IdpError` with the code `management_refused`), whose `refusal` is the API's code: `admin_account`, `not_disabled`, `disabled_by_admin`, `too_many_pending`, `insufficient_scope`, `invalid_token` or `invalid_request`. No answer at all is `management_unavailable`. Pass an `Idp` you already have (`Management(idp)`) to share its tokens and settings, and `url=` to point at another address than `<issuer>/api/auth/management`.

### Organizations

For a platform whose customers are companies, `Management.organizations` is Next-Identity Server's organization API (`ORGANIZATION_API=true` there). It's for one client only, the one an admin chooses as the platform on the server's Organizations screen; any other, or any before one is chosen, is refused with `not_the_platform`. The platform creates organizations under its own ids, proves their email domains with DNS records, and acts on the accounts at those domains **at once**, without an admin's approval. Accounts elsewhere, and admins', read as none.

```python
async with Management() as management:
    organizations = management.organizations
    acting = "platform-user-7"  # who in the platform asked: recorded beside each change

    acme = await organizations.create(org_id, "Acme", domains=["acme.com"], acting_user=acting)
    # acme.domains[0].record_name, .record_value: the TXT record the customer publishes; then:
    check = await organizations.verify_domains(acme.id, acting_user=acting)  # check.missing == ()

    ada = await organizations.find_account(acme.id, email="ada@acme.com")
    if ada:
        await organizations.disable(acme.id, ada.id, reason="Left the company", acting_user=acting)
```

| Method | Scope | Returns |
|---|---|---|
| `create(organization_id, name, domains=)` | `organizations:manage` | `Organization`, with each domain's record |
| `get(organization_id)` | `organizations:manage` | `Organization`, or None |
| `rename(organization_id, name)`, `set_domains(organization_id, domains)` | `organizations:manage` | `Organization`; verified domains it keeps stay verified |
| `verify_domains(organization_id)` | `organizations:manage` | `DomainCheck`: `organization`, `missing` |
| `settings(organization_id, require_sso=, require_two_factor=)` | `organizations:manage` | The `Organization`; with `require_sso`, its managed accounts must use its company sign-in once that's on; with `require_two_factor`, they must set up two-factor unless they sign in through it |
| `setup_link(organization_id, directory_sync=False)` | `organizations:manage` (and `organizations:directory` with `directory_sync`) | `SetupLink`: `url`, `expires_at`; a single-use link, valid 24 hours, for the organization's admin to set up its company sign-in, and directory sync with `directory_sync=True` |
| `end_setup_links(organization_id)` | `organizations:manage` | How many were live: ends every setup link the organization was given, and the setup sessions they started |
| `delete(organization_id)` | `organizations:manage` | True, or False when there was none; its company sign-in goes with it |
| `accounts(organization_id, page=)` | `organizations:accounts` | `OrganizationAccountPage`: `accounts`, `page`, `page_count`, `total`; 50 a page |
| `find_account(organization_id, email=)`, `find_account(organization_id, user_id=)` | `organizations:accounts` | `ManagedUser`, or None |
| `sign_out(organization_id, user_id)` | `organizations:accounts` | `ManagedUser`, signed out everywhere |
| `disable(organization_id, user_id, until=, reason=)` | `organizations:accounts` | `ManagedUser`, disabled until an aware `datetime` within a year or until enabled |
| `enable(organization_id, user_id)` | `organizations:accounts` | `ManagedUser`; only a disable this organization made |
| `reset_two_factor(organization_id, user_id)` | `organizations:accounts` | `ManagedUser`, two-factor off, its passkeys removed, signed out everywhere |
| `groups(organization_id, page=)` | `organizations:accounts` | `DirectoryGroupPage`: `groups`, `page`, `page_count`, `total`; the groups its directory pushed over SCIM, by name, 50 a page, each a `DirectoryGroup` (`name`, `external_id`, how many `members` the directory pushed) |
| `group_members(organization_id, group_id, page=)` | `organizations:accounts` | `DirectoryGroupMembers`: `group` and its managed `accounts`, or None for no such group |
| `account_groups(organization_id, user_id)` | `organizations:accounts` | The `DirectoryGroup`s a managed account is in, or None |
| `directory(organization_id)` | `organizations:directory` | `DirectorySync`: `url` for its identity provider and the `token` in force (`DirectoryTokenInfo`, never the token), or None when directory sync is off on the server |
| `directory_token(organization_id)` | `organizations:directory` | `DirectoryToken`: `url`, `token`, `expires_at`; shown once, and the one before stops at once |
| `revoke_directory_token(organization_id)` | `organizations:directory` | True, or False when there was none |

Every change takes `acting_user=`, the platform's user who asked (at most 200 characters, no line breaks), sent as `X-Acting-User`; the server records it and trusts it for nothing. Refusals are `ManagementError`s as above, with `not_the_platform`, `exists` (that id is taken), `domain_taken` (another organization claims the domain), `disabled_elsewhere` (an enable for a disable this organization didn't make), `not_disabled`, `admin_account` and `invalid_request` among their codes.

## Settings

Every setting is a keyword argument, or else an environment variable. They're checked on first use, and a `misconfigured` error names everything that's wrong.

| Option | Variable | |
|---|---|---|
| `issuer` | `IDP_ISSUER` | The auth server, `https://auth.example.com`. Plain `http` is allowed only on this machine, unless `allow_http` (`IDP_ALLOW_HTTP=true`). |
| `client_id`, `client_secret` | `IDP_CLIENT_ID`, `IDP_CLIENT_SECRET` | The client registered on the auth server. A public client has no secret. |
| `app_url` | `IDP_APP_URL` | Sign-in: this app's origin, `https://app.example.com`. |
| `secret` | `IDP_SECRET` | Sign-in: 32 characters or more, encrypting the cookies. A list (comma-separated) rotates it: the first encrypts, any of them decrypts. |
| `scopes` | `IDP_SCOPES` | Sign-in: default `openid profile email offline_access`. |
| `base_path`, `after_sign_in`, `after_sign_out`, `error_path` | | Sign-in: where the routes live (`/auth`), and where people land (`/`). |
| `sign_out_of_idp`, `reauthenticate_after_sign_out`, `userinfo` | | Sign-in: sign out of the auth server too by default; ask for the password again after a sign-out; read the email, name and picture from userinfo. |
| `pushed_authorization` | | Sign-in: push each sign-in's parameters first (RFC 9126): `True`, `False` (default) or `"auto"`. |
| `session_max_age`, `cookie_prefix`, `on_error` | | Sign-in: the session's lifetime (7 days), the cookie names (`nextidp`), and a function told about each failure (default: a log line). |
| `audience` | `IDP_AUDIENCE` | APIs: this API's URI, exactly as the auth server lists it. Every token must name it. |
| `resource` | `IDP_RESOURCE` | The API that tokens are asked for. Never used as `audience`. |
| `resource_metadata` | `IDP_RESOURCE_METADATA` | APIs: `True` or `ResourceMetadata(scopes, name)` publishes the metadata at `/.well-known/oauth-protected-resource` plus the audience's path. |
| `accept_own_tokens` | | APIs: also accept an opaque token issued to this client that doesn't name `audience`. |

## Errors

Everything raises `nextidp.IdpError`, whose `code` says why. `error.is_token_error` marks `missing_token`, `invalid_token` and `insufficient_scope`, the three you answer a caller with, and `token_refusal(error)` gives the status, headers and body. A refused webhook is `invalid_webhook`, answered with `webhook_error_answer(error)`. Messages never hold a token, a secret or a claim.

## Development

```sh
uv sync
uv run ruff check && uv run ruff format --check
uv run mypy
uv run pytest
uv run python scripts/generate_sync.py   # after changing src/nextidp/_async
```

`src/nextidp/_sync` is generated from `src/nextidp/_async` by `unasync`. Don't edit it; a test fails when it's out of date.

## License

MIT
