"""Receiving webhooks: the shared vectors (tokens Next-Identity Server signed, and ones it must
refuse), both clients, and the FastAPI and Flask routes.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import TYPE_CHECKING

import httpx
import pytest
import respx
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient
from flask import Flask

import nextidp
from nextidp import IdpError, WebhookEvent, aio
from nextidp import fastapi as nextidp_fastapi
from nextidp import flask as nextidp_flask

if TYPE_CHECKING:
    from collections.abc import Iterator

    from tests.conftest import Clock

VECTORS = json.loads((Path(__file__).parent / "webhook_vectors.json").read_text())
ISSUER: str = VECTORS["issuer"]
SETTINGS: dict[str, object] = {
    "issuer": ISSUER,
    "client_id": VECTORS["clientId"],
    "allow_http": True,
    "env": {},
}
CONTENT_TYPE = "application/secevent+jwt"
CREATED = VECTORS["valid"][0]
REFUSAL = VECTORS["invalid"][0]


@pytest.fixture
def keys_up() -> Iterator[respx.Route]:
    """The issuer that signed the vectors: its discovery document and its keys."""
    with respx.mock(assert_all_called=False) as router:
        router.get(f"{ISSUER}/.well-known/openid-configuration").mock(
            return_value=httpx.Response(
                200,
                json={
                    "issuer": ISSUER,
                    "authorization_endpoint": f"{ISSUER}/authorize",
                    "token_endpoint": f"{ISSUER}/token",
                    "jwks_uri": f"{ISSUER}/jwks",
                },
            )
        )
        yield router.get(f"{ISSUER}/jwks").mock(
            return_value=httpx.Response(200, json=VECTORS["jwks"])
        )


@pytest.fixture(autouse=True)
def signed_just_now(clock: Clock) -> Clock:
    clock.value = VECTORS["now"]
    return clock


def idp() -> nextidp.Idp:
    return nextidp.Idp(**SETTINGS)  # type: ignore[arg-type]


@pytest.mark.usefixtures("keys_up")
@pytest.mark.parametrize("vector", VECTORS["valid"], ids=lambda vector: vector["name"])
def test_takes_what_the_server_signed(vector: dict[str, object]) -> None:
    event = idp().verify_webhook(str(vector["token"]).encode(), content_type=CONTENT_TYPE)
    assert (event.type, event.uri, event.jti, event.payload, event.txn) == (
        vector["type"],
        vector["uri"],
        vector["jti"],
        vector["payload"],
        None,
    )


@pytest.mark.usefixtures("keys_up")
@pytest.mark.parametrize("vector", VECTORS["invalid"], ids=lambda vector: vector["name"])
def test_refuses_with_rfc_8935s_code(vector: dict[str, str]) -> None:
    with pytest.raises(IdpError) as refused:
        idp().verify_webhook(vector["token"].encode(), content_type=CONTENT_TYPE)
    assert (refused.value.code, refused.value.webhook_error) == ("invalid_webhook", vector["err"])


@pytest.mark.usefixtures("keys_up")
@pytest.mark.anyio
async def test_the_async_client_takes_and_refuses_the_same() -> None:
    async with aio.Idp(**SETTINGS) as client:  # type: ignore[arg-type]
        event = await client.verify_webhook(CREATED["token"].encode(), content_type=CONTENT_TYPE)
        assert event.type == "user.created"
        with pytest.raises(IdpError) as refused:
            await client.verify_webhook(REFUSAL["token"].encode(), content_type=CONTENT_TYPE)
        assert refused.value.webhook_error == REFUSAL["err"]


@pytest.mark.usefixtures("keys_up")
def test_refuses_another_content_type_and_an_old_token_unless_max_age_allows(
    signed_just_now: Clock,
) -> None:
    client = idp()
    token = CREATED["token"].encode()
    with pytest.raises(IdpError) as wrong_type:
        client.verify_webhook(token, content_type="application/jwt")
    assert wrong_type.value.webhook_error == "invalid_request"
    signed_just_now.advance(600)
    with pytest.raises(IdpError) as old:
        client.verify_webhook(token, content_type=CONTENT_TYPE)
    assert old.value.webhook_error == "invalid_request"
    assert (
        client.verify_webhook(token, content_type=CONTENT_TYPE, max_age=3600).jti == CREATED["jti"]
    )


def test_cant_check_one_while_the_keys_cant_be_fetched(keys_up: respx.Route) -> None:
    keys_up.mock(return_value=httpx.Response(503))
    with pytest.raises(IdpError) as unavailable:
        idp().verify_webhook(CREATED["token"].encode(), content_type=CONTENT_TYPE)
    assert unavailable.value.code == "discovery_failed"
    assert nextidp.webhook_error_answer(unavailable.value).status == 503


def test_needs_the_services_client_id() -> None:
    with pytest.raises(IdpError, match=r"client_id \(IDP_CLIENT_ID\)"):
        _ = nextidp.Idp(issuer=ISSUER, allow_http=True, env={}).webhook_config


@pytest.fixture
def fastapi_client() -> TestClient:
    hooks = nextidp_fastapi.Idp(**SETTINGS)  # type: ignore[arg-type]
    app = FastAPI()
    hooks.install(app)
    app.state.seen = []

    @app.post("/identity-events", status_code=202)
    # A default rather than Annotated: this file's annotations are strings, and `hooks` is local.
    async def identity_events(event: WebhookEvent = Depends(hooks.webhook_event)) -> None:  # noqa: B008
        app.state.seen.append(event.type)

    return TestClient(app)


@pytest.mark.usefixtures("keys_up")
def test_fastapi_takes_a_webhook_and_answers_a_refusal(fastapi_client: TestClient) -> None:
    headers = {"Content-Type": CONTENT_TYPE}
    taken = fastapi_client.post("/identity-events", content=CREATED["token"], headers=headers)
    assert taken.status_code == 202
    refused = fastapi_client.post("/identity-events", content=REFUSAL["token"], headers=headers)
    assert refused.status_code == 400
    assert refused.json() == {
        "err": REFUSAL["err"],
        "description": "It's addressed to another service.",
    }
    too_large = fastapi_client.post("/identity-events", content=b"a" * (65 * 1024), headers=headers)
    assert too_large.json()["err"] == "invalid_request"
    assert fastapi_client.app.state.seen == ["user.created"]  # type: ignore[attr-defined]


def test_fastapi_answers_503_without_keys(fastapi_client: TestClient, keys_up: respx.Route) -> None:
    keys_up.mock(return_value=httpx.Response(503))
    headers = {"Content-Type": CONTENT_TYPE}
    unavailable = fastapi_client.post("/identity-events", content=CREATED["token"], headers=headers)
    assert unavailable.status_code == 503


@pytest.mark.usefixtures("keys_up")
def test_flask_takes_a_webhook_and_answers_a_refusal() -> None:
    app = Flask(__name__)
    nextidp_flask.Idp(app, **SETTINGS)  # type: ignore[arg-type]
    seen: list[str] = []

    @app.post("/identity-events")
    @nextidp_flask.require_webhook
    def identity_events() -> None:
        seen.append(nextidp_flask.current_webhook().type)

    client = app.test_client()
    headers = {"Content-Type": CONTENT_TYPE}
    assert (
        client.post("/identity-events", data=CREATED["token"], headers=headers).status_code == 202
    )
    refused = client.post("/identity-events", data=REFUSAL["token"], headers=headers)
    assert refused.status_code == 400
    assert refused.json == {
        "err": REFUSAL["err"],
        "description": "It's addressed to another service.",
    }
    assert seen == ["user.created"]
