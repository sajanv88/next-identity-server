from __future__ import annotations

from typing import TYPE_CHECKING

import anyio
import pytest

from nextidp import IdpError
from nextidp.aio import Idp
from tests.fake_issuer import (
    ACCESS_TOKEN_TYPE,
    API_CLIENT_ID,
    API_CLIENT_SECRET,
    EXCHANGE_GRANT,
    ISSUER,
    FakeIssuer,
    form_of,
)

if TYPE_CHECKING:
    from tests.conftest import Clock

pytestmark = pytest.mark.anyio

ORDERS = "https://orders.example.test"


def mcp() -> Idp:
    return Idp(issuer=ISSUER, client_id=API_CLIENT_ID, client_secret=API_CLIENT_SECRET, env={})


async def test_trades_the_token_it_was_sent_for_one_for_the_api(issuer: FakeIssuer) -> None:
    subject = issuer.access_token()
    exchanged = await mcp().exchange_token(subject, resource=ORDERS, scopes=["orders:read"])
    [request] = issuer.calls("token")
    assert request.headers["authorization"].startswith("Basic ")
    assert form_of(request) == {
        "grant_type": EXCHANGE_GRANT,
        "subject_token": subject,
        "subject_token_type": ACCESS_TOKEN_TYPE,
        "requested_token_type": ACCESS_TOKEN_TYPE,
        "resource": ORDERS,
        "scope": "orders:read",
    }
    assert exchanged != subject


async def test_keeps_each_token_per_subject_api_and_scopes_sharing_one_request(
    issuer: FakeIssuer,
) -> None:
    issuer.slow_token_endpoint(0.05)
    idp = mcp()
    subject = issuer.access_token()
    tokens: list[str] = []

    async def exchange() -> None:
        tokens.append(await idp.exchange_token(subject, resource=ORDERS))

    async with anyio.create_task_group() as group:
        for _ in range(3):
            group.start_soon(exchange)
    assert len(set(tokens)) == 1
    assert await idp.exchange_token(subject, resource=ORDERS) == tokens[0]
    await idp.exchange_token(subject, resource=ORDERS, scopes=["orders:read"])
    await idp.exchange_token(issuer.access_token(), resource=ORDERS)
    await idp.exchange_token(subject, resource=f"{ORDERS}/v2")
    assert len(issuer.calls("token")) == 4


async def test_asks_again_once_the_token_it_came_from_is_about_to_expire(
    issuer: FakeIssuer, clock: Clock
) -> None:
    idp = mcp()
    subject = issuer.access_token(expires_in=120)
    first = await idp.exchange_token(subject, resource=ORDERS)
    clock.advance(59)
    assert await idp.exchange_token(subject, resource=ORDERS) == first
    clock.advance(1)
    assert await idp.exchange_token(subject, resource=ORDERS) != first


async def test_fails_with_token_exchange_failed_which_isnt_kept(issuer: FakeIssuer) -> None:
    idp = mcp()
    subject = issuer.access_token()
    with pytest.raises(IdpError) as caught:
        await idp.exchange_token(subject, resource=f"{ORDERS}/forbidden")
    assert caught.value.code == "token_exchange_failed"
    assert caught.value.message == "The token endpoint refused: invalid_target."
    assert subject not in str(caught.value)
    issuer.token_failure = (500, "server_error")
    with pytest.raises(IdpError):
        await idp.exchange_token(subject, resource=ORDERS)
    issuer.token_failure = None
    assert await idp.exchange_token(subject, resource=ORDERS)


async def test_needs_a_confidential_client_and_a_resource(issuer: FakeIssuer) -> None:
    public = Idp(issuer=ISSUER, client_id=API_CLIENT_ID, env={})
    with pytest.raises(IdpError, match="confidential client"):
        await public.exchange_token(issuer.access_token(), resource=ORDERS)
    with pytest.raises(IdpError, match="needs resource"):
        await mcp().exchange_token(issuer.access_token(), resource="")
