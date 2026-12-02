from __future__ import annotations

import json

import pytest

from nextidp import IdpError, ResourceMetadata, bearer_challenge
from nextidp.aio import Idp
from tests.fake_issuer import ISSUER, FakeIssuer

pytestmark = pytest.mark.anyio

MCP_URL = "https://mcp.example.test/mcp"
METADATA_URL = "https://mcp.example.test/.well-known/oauth-protected-resource/mcp"


def mcp(
    resource_metadata: bool | ResourceMetadata = True,  # noqa: FBT001, FBT002
    audience: str = MCP_URL,
) -> Idp:
    return Idp(issuer=ISSUER, audience=audience, resource_metadata=resource_metadata, env={})


class TestDocument:
    def test_is_off_unless_asked_for(self) -> None:
        idp = mcp(resource_metadata=False)
        assert idp.api_config.resource_metadata is None
        assert (
            idp.resource_metadata_answer("GET", "/.well-known/oauth-protected-resource/mcp") is None
        )
        with pytest.raises(IdpError, match="resource_metadata"):
            idp.resource_metadata_document()

    def test_names_the_auth_server_and_lists_the_scopes_and_name(self) -> None:
        idp = mcp(ResourceMetadata(scopes=["orders:read", "offline_access", " "], name="Orders"))
        assert idp.resource_metadata_document() == {
            "resource": MCP_URL,
            "authorization_servers": [ISSUER],
            "bearer_methods_supported": ["header"],
            "scopes_supported": ["orders:read"],
            "resource_name": "Orders",
        }

    @pytest.mark.parametrize(
        ("audience", "url"),
        [
            (MCP_URL, METADATA_URL),
            ("https://mcp.example.test/mcp/", METADATA_URL),
            (
                "https://mcp.example.test",
                "https://mcp.example.test/.well-known/oauth-protected-resource",
            ),
        ],
    )
    def test_puts_the_well_known_path_before_the_resources_path(
        self, audience: str, url: str
    ) -> None:
        metadata = mcp(audience=audience).api_config.resource_metadata
        assert metadata is not None
        assert metadata.url == url

    def test_turns_on_from_the_environment_and_needs_an_http_audience(self) -> None:
        env = {"IDP_ISSUER": ISSUER, "IDP_AUDIENCE": MCP_URL, "IDP_RESOURCE_METADATA": "true"}
        assert Idp(env=env).api_config.resource_metadata is not None
        with pytest.raises(IdpError, match='must be "true" or "false"'):
            _ = Idp(env={**env, "IDP_RESOURCE_METADATA": "yes"}).api_config
        with pytest.raises(IdpError, match="http\\(s\\) URL"):
            _ = Idp(env={**env, "IDP_AUDIENCE": "urn:orders"}).api_config

    def test_answers_get_head_and_preflight_at_its_path_only_readable_anywhere(self) -> None:
        idp = mcp()
        path = "/.well-known/oauth-protected-resource/mcp"
        get = idp.resource_metadata_answer("GET", path)
        assert get is not None
        assert get.status == 200
        assert json.loads(get.body)["resource"] == MCP_URL
        assert get.headers["Access-Control-Allow-Origin"] == "*"
        head = idp.resource_metadata_answer("HEAD", f"{path}/")
        assert head is not None
        assert (head.status, head.body) == (200, b"")
        options = idp.resource_metadata_answer("OPTIONS", path)
        assert options is not None
        assert options.status == 204
        post = idp.resource_metadata_answer("POST", path)
        assert post is not None
        assert (post.status, post.headers["Allow"]) == (405, "GET, HEAD, OPTIONS")
        assert idp.resource_metadata_answer("GET", "/.well-known/oauth-protected-resource") is None


class TestChallenges:
    async def test_name_the_metadata_and_the_scopes_without_a_token_and_for_a_bad_one(
        self, issuer: FakeIssuer
    ) -> None:
        idp = mcp()
        with pytest.raises(IdpError) as missing:
            await idp.verify_bearer(None, scopes=["orders:read"])
        assert bearer_challenge(missing.value) == (
            f'Bearer scope="orders:read", resource_metadata="{METADATA_URL}"'
        )
        with pytest.raises(IdpError) as bad:
            await idp.verify_bearer(f"Bearer {issuer.access_token()}", scopes=["orders:read"])
        assert bad.value.code == "invalid_token"
        assert bearer_challenge(bad.value).endswith(
            f'scope="orders:read", resource_metadata="{METADATA_URL}"'
        )

    async def test_answer_a_token_without_every_scope_with_403_naming_them_all(
        self, issuer: FakeIssuer
    ) -> None:
        token = issuer.access_token(aud=MCP_URL)
        with pytest.raises(IdpError) as caught:
            await mcp().verify_bearer(f"Bearer {token}", scopes=["orders:read", "orders:write"])
        assert caught.value.code == "insufficient_scope"
        challenge = bearer_challenge(caught.value)
        assert 'scope="orders:read orders:write"' in challenge
        assert f'resource_metadata="{METADATA_URL}"' in challenge

    async def test_hand_over_the_raw_token_for_exchange(self, issuer: FakeIssuer) -> None:
        token = issuer.access_token(aud=MCP_URL)
        checked = await mcp().verify_bearer(f"Bearer {token}", scopes=["orders:read"])
        assert checked.raw == token
        assert token not in repr(checked)

    def test_escape_quotes_in_the_description(self) -> None:
        error = IdpError("invalid_token", 'a "quoted" \\ word')
        assert bearer_challenge(error) == (
            'Bearer error="invalid_token", error_description="a \\"quoted\\" \\\\ word"'
        )
