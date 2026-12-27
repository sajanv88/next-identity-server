from __future__ import annotations

from typing import TYPE_CHECKING
from urllib.parse import parse_qs, urlencode, urlsplit

import pytest
from flask import Flask, request

from nextidp.flask import Idp, current_session, require_session
from tests.fake_issuer import APP_URL, CLIENT_ID, ISSUER, SECRET, FakeIssuer, form_of

if TYPE_CHECKING:
    from flask.testing import FlaskClient
    from werkzeug.test import TestResponse

    from tests.conftest import Clock

pytestmark = pytest.mark.usefixtures("issuer")


@pytest.fixture
def client() -> FlaskClient:
    app = Flask(__name__)
    Idp(
        app,
        sign_in=True,
        issuer=ISSUER,
        client_id=CLIENT_ID,
        app_url=APP_URL,
        secret=SECRET,
        env={},
    )

    @app.route("/me", methods=["GET", "POST"])
    @require_session
    def me() -> dict[str, object]:
        session = current_session()
        return {"name": session.user.name if session else None}

    @app.get("/cookie")
    def cookie() -> dict[str, str]:
        return {"cookie": request.headers.get("Cookie", "")}

    return app.test_client()


def query(url: str) -> dict[str, str]:
    return {name: values[0] for name, values in parse_qs(urlsplit(url).query).items()}


def sign_in(client: FlaskClient, issuer: FakeIssuer, path: str = "/auth/login") -> TestResponse:
    authorize = client.get(path, base_url=APP_URL).headers["Location"]
    code = issuer.issue_code(authorize)
    callback = f"/auth/callback?{urlencode({'code': code, 'state': query(authorize)['state']})}"
    return client.get(callback, base_url=APP_URL)


def test_signs_in_and_lets_the_session_through(client: FlaskClient, issuer: FakeIssuer) -> None:
    signed_out = client.get("/me?tab=2", base_url=APP_URL)
    assert signed_out.status_code == 302
    assert signed_out.headers["Location"] == "/auth/login?returnTo=%2Fme%3Ftab%3D2"
    callback = sign_in(client, issuer, signed_out.headers["Location"])
    assert callback.headers["Location"] == f"{APP_URL}/me?tab=2"
    assert client.get("/me", base_url=APP_URL).json == {"name": "Pat"}


def test_answers_401_to_a_signed_out_post(client: FlaskClient) -> None:
    assert client.post("/me", base_url=APP_URL).status_code == 401


def test_refreshes_a_session_about_to_expire(
    client: FlaskClient, issuer: FakeIssuer, clock: Clock
) -> None:
    sign_in(client, issuer)
    clock.advance(560)
    response = client.get("/cookie", base_url=APP_URL)
    assert any("__Host-nextidp.session=" in c for c in response.headers.getlist("Set-Cookie"))
    # A response with the person's session in it: no shared cache may keep it.
    assert response.headers["Cache-Control"] == "private, no-store"
    assert "Cookie" in response.headers["Vary"]
    grants = [form_of(call)["grant_type"] for call in issuer.calls("token")]
    assert grants.count("refresh_token") == 1
    assert client.get("/me", base_url=APP_URL).json == {"name": "Pat"}


def test_signs_out_from_this_app_only(client: FlaskClient, issuer: FakeIssuer) -> None:
    sign_in(client, issuer)
    foreign = client.post(
        "/auth/logout", base_url=APP_URL, headers={"Origin": "https://evil.example"}
    )
    assert foreign.status_code == 403
    response = client.post("/auth/logout", base_url=APP_URL, headers={"Origin": APP_URL})
    assert response.headers["Location"] == f"{APP_URL}/"
    assert client.get("/me", base_url=APP_URL).status_code == 302


def test_current_session_needs_sign_in() -> None:
    app = Flask(__name__)
    with app.test_request_context(), pytest.raises(RuntimeError, match="sign_in=True"):
        current_session()
