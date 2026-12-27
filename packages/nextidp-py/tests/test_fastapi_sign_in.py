from typing import Annotated
from urllib.parse import parse_qs, urlencode, urlsplit

import httpx
import pytest
from fastapi import Depends, FastAPI, Request

from nextidp._session import Session
from nextidp.fastapi import Idp
from tests.conftest import Clock
from tests.fake_issuer import APP_URL, CLIENT_ID, ISSUER, SECRET, FakeIssuer, form_of

pytestmark = [pytest.mark.anyio, pytest.mark.usefixtures("issuer")]


@pytest.fixture
def idp() -> Idp:
    return Idp(issuer=ISSUER, client_id=CLIENT_ID, app_url=APP_URL, secret=SECRET, env={})


@pytest.fixture
def client(idp: Idp) -> httpx.AsyncClient:
    app = FastAPI()
    idp.install(app, sign_in=True)

    @app.get("/me")
    async def me(session: Annotated[Session, Depends(idp.require_session)]) -> dict[str, object]:
        return {"name": session.user.name}

    @app.post("/me")
    async def change(session: Annotated[Session, Depends(idp.require_session)]) -> dict[str, str]:
        return {"id": session.user.id}

    @app.get("/cookie")
    async def cookie(request: Request) -> dict[str, str]:
        return {"cookie": request.headers.get("cookie", "")}

    transport = httpx.ASGITransport(app=app)
    return httpx.AsyncClient(transport=transport, base_url=APP_URL)


def query(url: str) -> dict[str, str]:
    return {name: values[0] for name, values in parse_qs(urlsplit(url).query).items()}


async def sign_in(
    client: httpx.AsyncClient, issuer: FakeIssuer, path: str = "/auth/login"
) -> httpx.Response:
    authorize = (await client.get(path)).headers["location"]
    code = issuer.issue_code(authorize)
    state = query(authorize)["state"]
    return await client.get(f"/auth/callback?{urlencode({'code': code, 'state': state})}")


async def test_signs_in_and_lets_the_session_through(
    client: httpx.AsyncClient, issuer: FakeIssuer
) -> None:
    signed_out = await client.get("/me?tab=2")
    assert signed_out.status_code == 302
    assert signed_out.headers["location"] == "/auth/login?returnTo=%2Fme%3Ftab%3D2"
    callback = await sign_in(client, issuer, signed_out.headers["location"])
    assert callback.headers["location"] == f"{APP_URL}/me?tab=2"
    assert (await client.get("/me")).json() == {"name": "Pat"}


async def test_answers_401_to_a_signed_out_post(client: httpx.AsyncClient) -> None:
    assert (await client.post("/me")).status_code == 401


async def test_refreshes_a_session_about_to_expire_for_the_page_and_the_browser(
    client: httpx.AsyncClient, issuer: FakeIssuer, clock: Clock
) -> None:
    await sign_in(client, issuer)
    before = client.cookies.get("__Host-nextidp.session")
    clock.advance(560)
    response = await client.get("/cookie")
    after = client.cookies.get("__Host-nextidp.session")
    assert after != before
    assert f"__Host-nextidp.session={after}" in response.json()["cookie"]
    # A response with the person's session in it: no shared cache may keep it.
    assert response.headers["cache-control"] == "private, no-store"
    assert "Cookie" in response.headers["vary"]
    grants = [form_of(call)["grant_type"] for call in issuer.calls("token")]
    assert grants.count("refresh_token") == 1


async def test_signs_out_from_this_app_only(client: httpx.AsyncClient, issuer: FakeIssuer) -> None:
    await sign_in(client, issuer)
    foreign = await client.post("/auth/logout", headers={"origin": "https://evil.example"})
    assert foreign.status_code == 403
    response = await client.post("/auth/logout", headers={"origin": APP_URL})
    assert response.headers["location"] == f"{APP_URL}/"
    assert (await client.get("/me")).status_code == 302


async def test_answers_500_when_sign_in_isnt_set_up() -> None:
    app = FastAPI()
    Idp(env={}).install(app, sign_in=True)
    transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
    async with httpx.AsyncClient(transport=transport, base_url=APP_URL) as client:
        assert (await client.get("/anything")).status_code == 500
