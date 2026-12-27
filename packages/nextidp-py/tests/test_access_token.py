from __future__ import annotations

import base64
import json
from typing import TYPE_CHECKING

import httpx
import pytest

from nextidp import IdpError, bearer_challenge, bearer_token
from nextidp.aio import Idp
from tests.fake_issuer import (
    API_CLIENT_ID,
    API_CLIENT_SECRET,
    API_URL,
    CLIENT_ID,
    ISSUER,
    FakeIssuer,
)

if TYPE_CHECKING:
    from tests.conftest import Clock

pytestmark = pytest.mark.anyio


def api(**options: object) -> Idp:
    settings: dict[str, object] = {"issuer": ISSUER, "audience": API_URL, "env": {}, **options}
    return Idp(**settings)  # type: ignore[arg-type]


async def refusal(idp: Idp, token: str, scopes: tuple[str, ...] = ()) -> IdpError:
    with pytest.raises(IdpError) as caught:
        await idp.verify_access_token(token, scopes=scopes)
    return caught.value


class TestJwtAccessTokens:
    async def test_accepts_the_issuers_token_for_this_api_and_says_who_its_for(
        self, issuer: FakeIssuer
    ) -> None:
        token = await api().verify_access_token(issuer.access_token())
        assert token.subject == "user-1"
        assert token.client_id == CLIENT_ID
        assert not token.is_service
        assert token.scopes == ("openid", "orders:read")
        assert API_URL in token.audience
        assert token.expires_at is not None
        assert token.claims["jti"]

    async def test_knows_a_service_calling_as_itself(self, issuer: FakeIssuer) -> None:
        jwt = issuer.access_token({"sub": CLIENT_ID})
        assert (await api().verify_access_token(jwt)).is_service

    async def test_needs_only_the_issuer_and_audience_never_taking_it_from_resource(
        self, issuer: FakeIssuer
    ) -> None:
        idp = Idp(env={"IDP_ISSUER": ISSUER, "IDP_RESOURCE": API_URL})
        with pytest.raises(IdpError, match=r"audience \(IDP_AUDIENCE\) is required") as caught:
            await idp.verify_access_token(issuer.access_token())
        assert caught.value.code == "misconfigured"
        idp = Idp(env={"IDP_ISSUER": ISSUER, "IDP_AUDIENCE": API_URL})
        assert (await idp.verify_access_token(issuer.access_token())).subject == "user-1"

    async def test_refuses_another_api_another_key_and_an_expired_token(
        self, issuer: FakeIssuer
    ) -> None:
        idp = api()
        for token in (
            issuer.access_token(aud="https://other.example.test"),
            # RFC 7519: a string aud is one audience, so this API inside a longer one isn't named.
            issuer.access_token(aud=f"{API_URL} https://other.example.test"),
            issuer.access_token(forge=True),
            issuer.access_token(expires_in=-120),
        ):
            error = await refusal(idp, token)
            assert (error.code, error.status) == ("invalid_token", 401)

    async def test_accepts_ed25519_but_not_the_deprecated_eddsa_name(
        self, issuer: FakeIssuer
    ) -> None:
        token = issuer.access_token(alg="Ed25519")
        assert (await api().verify_access_token(token)).subject == "user-1"
        renamed = _with_header(token, alg="EdDSA")
        assert (await refusal(api(), renamed)).code == "invalid_token"

    async def test_allows_a_minute_of_clock_skew(self, issuer: FakeIssuer) -> None:
        token = issuer.access_token(expires_in=-30)
        assert (await api().verify_access_token(token)).subject == "user-1"

    async def test_refuses_an_id_token_and_an_unsigned_token(self, issuer: FakeIssuer) -> None:
        idp = api()
        assert (await refusal(idp, issuer.access_token(typ="JWT"))).code == "invalid_token"
        assert (await refusal(idp, issuer.access_token(typ=None))).code == "invalid_token"
        header = base64.urlsafe_b64encode(json.dumps({"alg": "none", "typ": "at+jwt"}).encode())
        payload = issuer.access_token().split(".")[1]
        unsigned = f"{header.decode().rstrip('=')}.{payload}."
        assert (await refusal(idp, unsigned)).code == "invalid_token"

    async def test_refuses_a_token_without_a_scope_the_route_needs(
        self, issuer: FakeIssuer
    ) -> None:
        error = await refusal(api(), issuer.access_token(), ("orders:read", "orders:write"))
        assert (error.code, error.status) == ("insufficient_scope", 403)
        assert error.scopes == ("orders:read", "orders:write")
        assert bearer_challenge(error) == (
            'Bearer error="insufficient_scope", '
            'error_description="The access token lacks: orders:write.", '
            'scope="orders:read orders:write"'
        )

    async def test_fetches_the_keys_once_and_again_for_a_new_key_at_most_once_a_minute(
        self, issuer: FakeIssuer, clock: Clock
    ) -> None:
        idp = api()
        await idp.verify_access_token(issuer.access_token())
        await idp.verify_access_token(issuer.access_token())
        assert len(issuer.calls("jwks")) == 1
        await refusal(idp, _with_kid(issuer.access_token(), "k2"))
        assert len(issuer.calls("jwks")) == 1
        clock.advance(61)
        await refusal(idp, _with_kid(issuer.access_token(), "k2"))
        assert len(issuer.calls("jwks")) == 2

    async def test_is_not_a_refusal_when_the_keys_cant_be_fetched(self, issuer: FakeIssuer) -> None:
        issuer.routes["jwks"].mock(return_value=httpx.Response(503))
        error = await refusal(api(), issuer.access_token())
        assert error.code == "discovery_failed"
        assert not error.is_token_error


def _with_header(token: str, **changes: str) -> str:
    header, rest = token.split(".", 1)
    decoded = json.loads(base64.urlsafe_b64decode(header + "=" * (-len(header) % 4)))
    encoded = base64.urlsafe_b64encode(json.dumps({**decoded, **changes}).encode())
    return f"{encoded.decode().rstrip('=')}.{rest}"


def _with_kid(token: str, kid: str) -> str:
    return _with_header(token, kid=kid)


class TestBearerHeaders:
    @pytest.mark.parametrize(
        ("header", "token"),
        [
            ("Bearer abc.def-_~+/=", "abc.def-_~+/="),
            ("bearer  abc", "abc"),
            ("Basic abc", None),
            ("Bearer", None),
            ("Bearer a b", None),
            ("", None),
            (None, None),
        ],
    )
    def test_reads_bearer_tokens_only(self, header: str | None, token: str | None) -> None:
        assert bearer_token(header) == token

    async def test_answers_a_missing_token_with_a_bare_challenge(self) -> None:
        with pytest.raises(IdpError) as caught:
            await api().verify_bearer(None)
        assert (caught.value.code, caught.value.status) == ("missing_token", 401)
        assert bearer_challenge(caught.value) == "Bearer"


class TestOpaqueTokens:
    def api(self) -> Idp:
        return api(client_id=API_CLIENT_ID, client_secret=API_CLIENT_SECRET)

    async def test_asks_with_this_apis_credentials_and_keeps_the_answer_a_minute(
        self, issuer: FakeIssuer, clock: Clock
    ) -> None:
        idp = self.api()
        token = issuer.opaque_token(aud=API_URL)
        assert (await idp.verify_access_token(token)).subject == "user-1"
        issuer.opaque.pop(token)
        assert (await idp.verify_access_token(token)).subject == "user-1"
        assert len(issuer.calls("introspect")) == 1
        clock.advance(61)
        assert (await refusal(idp, token)).message == "The access token isn't active."

    async def test_refuses_a_token_for_another_api_even_its_own_unless_accept_own_tokens(
        self, issuer: FakeIssuer
    ) -> None:
        other = issuer.opaque_token(aud="https://other.example.test")
        own = issuer.opaque_token(client_id=API_CLIENT_ID)
        joined = issuer.opaque_token(aud=f"{API_URL} https://other.example.test")
        idp = self.api()
        assert (await refusal(idp, other)).message == "The access token is for another API."
        assert (await refusal(idp, joined)).message == "The access token is for another API."
        listed = issuer.opaque_token(aud=["https://other.example.test", API_URL])
        assert (await idp.verify_access_token(listed)).subject
        assert (await refusal(idp, own)).message == "The access token is for another API."
        accepting = api(
            client_id=API_CLIENT_ID, client_secret=API_CLIENT_SECRET, accept_own_tokens=True
        )
        assert (await accepting.verify_access_token(own)).client_id == API_CLIENT_ID
        assert (await refusal(accepting, other)).code == "invalid_token"

    async def test_never_lets_the_client_secret_reach_an_error(self, issuer: FakeIssuer) -> None:
        def fail(request: httpx.Request) -> httpx.Response:
            raise httpx.ConnectError(
                f"refused: {request.headers['authorization']}", request=request
            )

        issuer.routes["introspect"].mock(side_effect=fail)
        with pytest.raises(IdpError) as caught:
            await self.api().verify_access_token(issuer.opaque_token(aud=API_URL))
        secret = base64.b64encode(f"{API_CLIENT_ID}:{API_CLIENT_SECRET}".encode()).decode()
        chain: list[BaseException] = []
        error: BaseException | None = caught.value
        while error is not None:
            chain.append(error)
            error = error.__cause__ or error.__context__
        assert caught.value.code == "discovery_failed"
        assert [type(e).__name__ for e in chain] == ["IdpError", "RequestFailedError"]
        assert all(secret not in repr(e) and secret not in str(e) for e in chain)

    async def test_cant_be_checked_without_credentials(self, issuer: FakeIssuer) -> None:
        error = await refusal(api(), issuer.opaque_token(aud=API_URL))
        assert error.code == "invalid_token"
        assert "Ask for tokens with `resource`" in error.message
        assert not issuer.calls("introspect")

    async def test_wrong_credentials_are_a_setting_to_fix_not_a_refusal(
        self, issuer: FakeIssuer
    ) -> None:
        idp = api(client_id=API_CLIENT_ID, client_secret="wrong")
        error = await refusal(idp, issuer.opaque_token(aud=API_URL))
        assert (error.code, error.status) == ("misconfigured", 401)


class TestDiscovery:
    async def test_is_fetched_once_and_a_failure_isnt_kept(self, issuer: FakeIssuer) -> None:
        idp = api()
        issuer.discovery_status = 500
        error = await refusal(idp, issuer.access_token())
        assert error.code == "discovery_failed"
        assert len(issuer.calls("discovery")) == 3
        issuer.discovery_status = 200
        await idp.verify_access_token(issuer.access_token())
        await idp.verify_access_token(issuer.access_token())
        assert len(issuer.calls("discovery")) == 4

    async def test_refuses_a_document_for_another_issuer(self, issuer: FakeIssuer) -> None:
        issuer.router.get(f"{ISSUER}/tenant/.well-known/openid-configuration").mock(
            return_value=httpx.Response(200, json=issuer.discovery_document())
        )
        error = await refusal(api(issuer=f"{ISSUER}/tenant"), issuer.access_token())
        assert error.message == "The discovery document names a different issuer."


class TestSettings:
    @pytest.mark.parametrize(
        ("options", "problem"),
        [
            ({"issuer": "auth.example.test"}, "must be a URL"),
            ({"issuer": "https://auth.example.test?x=1"}, "no query"),
            ({"issuer": "http://auth.example.test"}, "must be https"),
            ({"audience": "not a uri"}, "audience (IDP_AUDIENCE) must be an absolute URI"),
        ],
    )
    def test_names_every_problem(self, options: dict[str, str], problem: str) -> None:
        with pytest.raises(IdpError) as caught:
            _ = api(**options).api_config
        assert caught.value.code == "misconfigured"
        assert problem in caught.value.message

    def test_allows_http_on_this_machine_or_when_asked(self) -> None:
        assert api(issuer="http://localhost:3000/").api_config.issuer == "http://localhost:3000"
        assert api(issuer="http://auth.localhost").api_config.issuer == "http://auth.localhost"
        allowed = api(issuer="http://auth:3000", allow_http=True)
        assert allowed.api_config.issuer == "http://auth:3000"
        from_env = Idp(
            env={
                "IDP_ISSUER": "http://auth:3000",
                "IDP_AUDIENCE": API_URL,
                "IDP_ALLOW_HTTP": "true",
            }
        )
        assert from_env.api_config.issuer == "http://auth:3000"

    def test_keeps_the_audience_exactly_as_written(self) -> None:
        assert api(audience=f"{API_URL}/").api_config.audience == f"{API_URL}/"
