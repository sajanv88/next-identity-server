from __future__ import annotations

from typing import TYPE_CHECKING

import pytest
from flask import Flask

from nextidp import ResourceMetadata
from nextidp.flask import Idp, current_token, require_token
from tests.fake_issuer import API_URL, ISSUER, FakeIssuer

if TYPE_CHECKING:
    from flask.testing import FlaskClient


@pytest.fixture
def client() -> FlaskClient:
    app = Flask(__name__)
    Idp(app, issuer=ISSUER, audience=API_URL, resource_metadata=ResourceMetadata(), env={})

    @app.get("/me")
    @require_token
    def me() -> dict[str, object]:
        return {"subject": current_token().subject}

    @app.post("/orders")
    @require_token(scopes=["orders:write"])
    def add_order() -> dict[str, object]:
        return {"subject": current_token().subject}

    return app.test_client()


def bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def test_lets_a_good_token_through(client: FlaskClient, issuer: FakeIssuer) -> None:
    assert client.get("/me", headers=bearer(issuer.access_token())).json == {"subject": "user-1"}


def test_answers_401_without_a_token_and_403_without_a_scope(
    client: FlaskClient, issuer: FakeIssuer
) -> None:
    metadata = f'resource_metadata="{API_URL}/.well-known/oauth-protected-resource"'
    missing = client.get("/me")
    assert missing.status_code == 401
    assert missing.headers["WWW-Authenticate"] == f"Bearer {metadata}"
    refused = client.post("/orders", headers=bearer(issuer.access_token()))
    assert refused.status_code == 403
    assert refused.json == {
        "error": "insufficient_scope",
        "error_description": "The access token lacks: orders:write.",
    }
    assert refused.headers["Cache-Control"] == "no-store"


def test_answers_503_when_a_token_cant_be_checked(client: FlaskClient, issuer: FakeIssuer) -> None:
    issuer.discovery_status = 500
    assert client.get("/me", headers=bearer(issuer.access_token())).status_code == 503


def test_serves_the_metadata(client: FlaskClient) -> None:
    response = client.get("/.well-known/oauth-protected-resource")
    assert response.json == {
        "resource": API_URL,
        "authorization_servers": [ISSUER],
        "bearer_methods_supported": ["header"],
    }
    assert client.options("/.well-known/oauth-protected-resource").status_code == 204
    assert client.head("/.well-known/oauth-protected-resource").data == b""
    assert client.get("/.well-known/oauth-protected-resource/other").status_code == 404


def test_says_what_to_do_when_it_isnt_set_up() -> None:
    app = Flask(__name__)

    @app.get("/me")
    @require_token
    def me() -> str:
        return "never"

    app.testing = True
    with pytest.raises(RuntimeError, match="init_app"):
        app.test_client().get("/me", headers=bearer("x"))
    with app.test_request_context(), pytest.raises(RuntimeError, match="require_token"):
        current_token()
