from __future__ import annotations

from typing import TYPE_CHECKING

import anyio
import httpx
import pytest

from nextidp import IdpError
from nextidp.aio import Idp, ServiceTokenAuth
from tests.fake_issuer import (
    API_CLIENT_ID,
    API_CLIENT_SECRET,
    API_URL,
    ISSUER,
    FakeIssuer,
    form_of,
)

if TYPE_CHECKING:
    import respx

    from tests.conftest import Clock

pytestmark = pytest.mark.anyio


def service(**options: object) -> Idp:
    settings: dict[str, object] = {
        "issuer": ISSUER,
        "client_id": API_CLIENT_ID,
        "client_secret": API_CLIENT_SECRET,
        "env": {},
        **options,
    }
    return Idp(**settings)  # type: ignore[arg-type]


class TestServiceToken:
    async def test_is_asked_for_with_the_clients_credentials_scopes_and_api(
        self, issuer: FakeIssuer
    ) -> None:
        token = await service().service_token(scopes=["b", "a", "a"], resource=API_URL)
        [request] = issuer.calls("token")
        assert request.headers["authorization"].startswith("Basic ")
        assert form_of(request) == {
            "grant_type": "client_credentials",
            "scope": "a b",
            "resource": API_URL,
        }
        assert token

    async def test_is_for_idp_resource_when_a_call_names_no_api(self, issuer: FakeIssuer) -> None:
        idp = Idp(
            env={
                "IDP_ISSUER": ISSUER,
                "IDP_CLIENT_ID": API_CLIENT_ID,
                "IDP_CLIENT_SECRET": API_CLIENT_SECRET,
                "IDP_RESOURCE": API_URL,
            }
        )
        await idp.service_token()
        assert form_of(issuer.calls("token")[0])["resource"] == API_URL

    async def test_is_kept_per_scopes_and_api(self, issuer: FakeIssuer) -> None:
        idp = service()
        first = await idp.service_token(scopes=["a", "b"])
        assert await idp.service_token(scopes=["b", "a"]) == first
        assert await idp.service_token(scopes=["a"]) != first
        assert await idp.service_token(scopes=["a", "b"], resource=API_URL) != first
        assert len(issuer.calls("token")) == 3

    async def test_is_asked_for_once_by_calls_at_the_same_time(self, issuer: FakeIssuer) -> None:
        issuer.slow_token_endpoint(0.05)
        idp = service()
        tokens: list[str] = []

        async def ask() -> None:
            tokens.append(await idp.service_token())

        async with anyio.create_task_group() as group:
            for _ in range(5):
                group.start_soon(ask)
        assert len(set(tokens)) == 1
        assert len(issuer.calls("token")) == 1

    @pytest.mark.parametrize(("lifetime", "kept_for"), [(600, 540), (60, 30)])
    async def test_is_renewed_a_minute_before_it_expires_or_halfway_through_a_short_life(
        self, issuer: FakeIssuer, clock: Clock, lifetime: int, kept_for: int
    ) -> None:
        issuer.service_token_lifetime = lifetime
        idp = service()
        first = await idp.service_token()
        clock.advance(kept_for - 1)
        assert await idp.service_token() == first
        clock.advance(1)
        assert await idp.service_token() != first

    async def test_isnt_kept_without_a_lifetime(self, issuer: FakeIssuer) -> None:
        issuer.service_token_lifetime = None
        idp = service()
        assert await idp.service_token() != await idp.service_token()

    @pytest.mark.usefixtures("issuer")
    async def test_is_asked_for_again_when_fresh_or_once_an_api_refused_it(self) -> None:
        idp = service()
        first = await idp.service_token()
        second = await idp.service_token(fresh=True)
        assert second != first
        idp.drop_service_token(second)
        assert await idp.service_token() not in {first, second}

    async def test_fails_with_the_refusal_which_isnt_kept(self, issuer: FakeIssuer) -> None:
        idp = service()
        with pytest.raises(IdpError) as caught:
            await idp.service_token(scopes=["forbidden"])
        assert caught.value.code == "service_token_failed"
        assert caught.value.message == "The token endpoint refused: invalid_scope."
        issuer.token_failure = (503, "temporarily_unavailable")
        with pytest.raises(IdpError):
            await idp.service_token()
        issuer.token_failure = None
        assert await idp.service_token()

    async def test_needs_a_confidential_client(self) -> None:
        with pytest.raises(IdpError) as caught:
            await Idp(issuer=ISSUER, client_id=API_CLIENT_ID, env={}).service_token()
        assert caught.value.code == "misconfigured"
        assert "client_secret (IDP_CLIENT_SECRET) is required" in caught.value.message

    async def test_refuses_a_resource_or_scope_with_spaces(self) -> None:
        with pytest.raises(IdpError, match="absolute URI"):
            await service().service_token(resource="https://a.test b")
        with pytest.raises(IdpError, match="can't hold spaces"):
            await service().service_token(scopes=["a b"])


class TestServiceTokenAuth:
    @pytest.fixture
    def api(self, issuer: FakeIssuer) -> respx.Route:
        return issuer.router.get(f"{API_URL}/orders").mock(return_value=httpx.Response(200))

    async def test_puts_the_token_on_every_request_in_place_of_any_authorization(
        self, api: respx.Route
    ) -> None:
        idp = service(resource=API_URL)
        token = await idp.service_token()
        async with httpx.AsyncClient(auth=idp.service_token_auth()) as client:
            await client.get(f"{API_URL}/orders", headers={"AUTHORIZATION": "Bearer theirs"})
        assert api.calls.last.request.headers["authorization"] == f"Bearer {token}"

    async def test_gets_a_new_token_when_the_api_refuses_the_kept_one(
        self, issuer: FakeIssuer, api: respx.Route
    ) -> None:
        api.side_effect = [httpx.Response(401), httpx.Response(200)]
        idp = service(resource=API_URL)
        async with httpx.AsyncClient(auth=idp.service_token_auth()) as client:
            response = await client.get(f"{API_URL}/orders")
        first, second = (call.request.headers["authorization"] for call in api.calls)
        assert response.status_code == 200
        assert first != second
        assert len(issuer.calls("token")) == 2

    async def test_gives_up_after_one_more_try(self, api: respx.Route) -> None:
        api.mock(return_value=httpx.Response(401))
        async with httpx.AsyncClient(auth=service(resource=API_URL).service_token_auth()) as client:
            response = await client.get(f"{API_URL}/orders")
        assert response.status_code == 401
        assert api.call_count == 2

    async def test_sends_nothing_when_no_token_can_be_had(
        self, issuer: FakeIssuer, api: respx.Route
    ) -> None:
        issuer.token_failure = (401, "invalid_client")
        async with httpx.AsyncClient(auth=service(resource=API_URL).service_token_auth()) as client:
            with pytest.raises(IdpError):
                await client.get(f"{API_URL}/orders")
        assert not api.called

    async def test_sends_the_token_to_the_apis_origin_only(
        self, issuer: FakeIssuer, api: respx.Route
    ) -> None:
        elsewhere = issuer.router.get("https://evil.example.test/").mock(
            return_value=httpx.Response(200)
        )
        plain = issuer.router.get("http://api.example.test/orders").mock(
            return_value=httpx.Response(200)
        )
        auth = service().service_token_auth(origins=[f"{API_URL}:443"])
        async with httpx.AsyncClient(auth=auth) as client:
            await client.get(f"{API_URL}/orders")
            await client.get("https://evil.example.test/")
            await client.get(f"{API_URL.replace('https', 'http')}/orders")
        assert api.calls.last.request.headers["authorization"].startswith("Bearer ")
        assert "authorization" not in elsewhere.calls.last.request.headers
        assert "authorization" not in plain.calls.last.request.headers

    def test_refuses_to_start_without_knowing_where_the_token_may_go(self) -> None:
        with pytest.raises(IdpError, match="needs origins"):
            service().service_token_auth()
        with pytest.raises(IdpError, match="needs origins"):
            service(resource="urn:orders").service_token_auth()
        with pytest.raises(IdpError, match="http\\(s\\) URLs"):
            service().service_token_auth(origins=["ftp://files.example.test"])

    def test_refuses_the_wrong_kind_of_client(self) -> None:
        auth: ServiceTokenAuth = service(resource=API_URL).service_token_auth()
        with httpx.Client(auth=auth) as client, pytest.raises(TypeError, match="AsyncClient"):
            client.get(f"{API_URL}/orders")
