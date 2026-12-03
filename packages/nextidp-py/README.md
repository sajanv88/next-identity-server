# nextidp for Python

OAuth for Python APIs, MCP servers and services, against [Next-Identity Server](https://github.com/sajanv88/next-identity-server) or any OpenID provider:

- **Access token checks.** A JWT is checked against the issuer's keys and an opaque token by introspection, then its scopes, with RFC 6750's 401 and 403 challenges.
- **Protected resource metadata** (RFC 9728), so MCP clients find the auth server on their own.
- **Token exchange** (RFC 8693), so an MCP server calls the next API as the person instead of passing their token on.
- **Service tokens** (client credentials), with an httpx auth that sends them to your API only.

It comes with adapters for FastAPI, Flask and the MCP Python SDK. Sign-in for web apps comes next; until then, [`nextidp` on npm](https://www.npmjs.com/package/nextidp) has it.

```sh
pip install "nextidp[fastapi]"   # or [flask], [mcp]
```

Python 3.11 or newer. `nextidp.Idp` is synchronous, for Flask and other WSGI apps. `nextidp.aio.Idp` is the same API for asyncio.

## FastAPI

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

## Flask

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

## Settings

Every setting is a keyword argument, or else an environment variable. They're checked on first use, and a `misconfigured` error names everything that's wrong.

| Option | Variable | |
|---|---|---|
| `issuer` | `IDP_ISSUER` | The auth server, `https://auth.example.com`. Plain `http` is allowed only on this machine, unless `allow_http` (`IDP_ALLOW_HTTP=true`). |
| `audience` | `IDP_AUDIENCE` | This API's URI, exactly as the auth server lists it. Every token must name it. |
| `client_id`, `client_secret` | `IDP_CLIENT_ID`, `IDP_CLIENT_SECRET` | For introspection, service tokens and token exchange. |
| `resource` | `IDP_RESOURCE` | The API a service token is for when a call names none. Never used as `audience`. |
| `resource_metadata` | `IDP_RESOURCE_METADATA` | `True` or `ResourceMetadata(scopes, name)` publishes the metadata at `/.well-known/oauth-protected-resource` plus the audience's path. |
| `accept_own_tokens` | | Also accept an opaque token issued to this client that doesn't name `audience`. |

## Errors

Everything raises `nextidp.IdpError`, whose `code` says why: `missing_token`, `invalid_token`, `insufficient_scope`, `misconfigured`, `discovery_failed`, `service_token_failed` or `token_exchange_failed`. `error.is_token_error` marks the three you answer a caller with, and `token_refusal(error)` gives the status, headers and body. Messages never hold a token, a secret or a claim.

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
