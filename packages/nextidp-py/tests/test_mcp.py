from __future__ import annotations

import httpx
import pytest
from mcp.server.mcpserver import MCPServer

from nextidp import IdpError, ResourceMetadata
from nextidp.aio import Idp
from nextidp.mcp import TokenVerifier, auth_settings
from tests.fake_issuer import ISSUER, FakeIssuer

pytestmark = pytest.mark.anyio

MCP_URL = "https://mcp.example.test/mcp"


@pytest.fixture
def idp() -> Idp:
    return Idp(issuer=ISSUER, audience=MCP_URL, resource_metadata=ResourceMetadata(), env={})


async def test_hands_the_sdk_a_checked_token(idp: Idp, issuer: FakeIssuer) -> None:
    token = issuer.access_token(aud=MCP_URL)
    checked = await TokenVerifier(idp).verify_token(token)
    assert checked is not None
    assert (checked.subject, checked.resource, checked.token) == ("user-1", MCP_URL, token)
    assert checked.scopes == ["openid", "orders:read"]


async def test_refuses_a_bad_token_and_raises_when_it_cant_check_one(
    idp: Idp, issuer: FakeIssuer
) -> None:
    assert await TokenVerifier(idp).verify_token(issuer.access_token()) is None
    issuer.discovery_status = 503
    unreachable = Idp(issuer=ISSUER, audience=MCP_URL, env={})
    with pytest.raises(IdpError):
        await TokenVerifier(unreachable).verify_token(issuer.access_token(aud=MCP_URL))


def test_names_the_issuer_and_this_server_in_the_sdks_settings(idp: Idp) -> None:
    settings = auth_settings(idp, required_scopes=["orders:read"])
    assert str(settings.issuer_url) == ISSUER
    assert str(settings.resource_server_url) == MCP_URL
    assert settings.required_scopes == ["orders:read"]


async def test_an_mcp_server_challenges_a_caller_without_a_token(
    idp: Idp, issuer: FakeIssuer
) -> None:
    server = MCPServer(
        "Orders",
        token_verifier=TokenVerifier(idp),
        auth=auth_settings(idp, required_scopes=["orders:read"]),
    )
    app = server.streamable_http_app()
    transport = httpx.ASGITransport(app=app)
    async with (
        app.router.lifespan_context(app),
        httpx.AsyncClient(transport=transport, base_url="https://mcp.example.test") as client,
    ):
        refused = await client.post("/mcp", json={})
        assert refused.status_code == 401
        assert "resource_metadata=" in refused.headers["www-authenticate"]
        token = issuer.access_token(aud=MCP_URL)
        accepted = await client.post("/mcp", json={}, headers={"Authorization": f"Bearer {token}"})
        assert accepted.status_code != 401
