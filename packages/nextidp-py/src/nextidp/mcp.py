"""The MCP Python SDK: an MCP server whose callers sign in with the auth server.

```python
idp = Idp(audience="https://mcp.example.com/mcp")
server = MCPServer(
    "Orders",
    token_verifier=TokenVerifier(idp),
    auth=auth_settings(idp, required_scopes=["orders:read"]),
)
```
"""

from collections.abc import Sequence

from mcp.server.auth.provider import AccessToken as McpAccessToken
from mcp.server.auth.settings import AuthSettings

from nextidp import aio
from nextidp.errors import IdpError

__all__ = ["TokenVerifier", "auth_settings"]


class TokenVerifier:
    """The SDK's ``TokenVerifier``: checks each bearer token with ``nextidp.aio.Idp``.

    A refused token is ``None``, so the SDK answers 401; a token that can't be checked right
    now raises, so it's never let through. Scopes are the SDK's ``required_scopes``.
    """

    def __init__(self, idp: aio.Idp) -> None:
        self._idp = idp

    async def verify_token(self, token: str) -> McpAccessToken | None:
        try:
            checked = await self._idp.verify_access_token(token)
        except IdpError as error:
            if error.is_token_error:
                return None
            raise
        return McpAccessToken(
            token=token,
            client_id=checked.client_id or "",
            scopes=list(checked.scopes),
            expires_at=checked.expires_at,
            resource=self._idp.api_config.audience,
            subject=checked.subject,
            claims=dict(checked.claims),
        )


def auth_settings(idp: aio.Idp, *, required_scopes: Sequence[str] = ()) -> AuthSettings:
    """The SDK's ``AuthSettings`` for this MCP server: the issuer, its own URL, the scopes."""
    config = idp.api_config
    return AuthSettings.model_validate(
        {
            "issuer_url": config.issuer,
            "resource_server_url": config.audience,
            "required_scopes": list(required_scopes) or None,
            "validate_token_resource": True,
        }
    )
