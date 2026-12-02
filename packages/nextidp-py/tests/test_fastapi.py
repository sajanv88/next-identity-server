from typing import Annotated

import httpx
import pytest
from fastapi import APIRouter, FastAPI, Security

from nextidp import AccessToken, ResourceMetadata
from nextidp.fastapi import Idp
from tests.fake_issuer import API_URL, ISSUER, FakeIssuer

pytestmark = pytest.mark.anyio


@pytest.fixture
def idp() -> Idp:
    return Idp(issuer=ISSUER, audience=API_URL, resource_metadata=ResourceMetadata(), env={})


@pytest.fixture
def app(idp: Idp) -> FastAPI:
    app = FastAPI(lifespan=idp.lifespan)
    idp.install(app)
    orders = APIRouter(
        prefix="/orders", dependencies=[Security(idp.require_token, scopes=["orders:read"])]
    )

    @orders.get("")
    async def list_orders(
        token: Annotated[AccessToken, Security(idp.require_token)],
    ) -> dict[str, object]:
        return {"subject": token.subject}

    @orders.post("")
    async def add_order(
        token: Annotated[AccessToken, Security(idp.require_token, scopes=["orders:write"])],
    ) -> dict[str, object]:
        return {"subject": token.subject}

    app.include_router(orders)
    return app


@pytest.fixture
def client(app: FastAPI) -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=API_URL)


async def test_lets_a_good_token_through(client: httpx.AsyncClient, issuer: FakeIssuer) -> None:
    response = await client.get(
        "/orders", headers={"Authorization": f"Bearer {issuer.access_token()}"}
    )
    assert response.json() == {"subject": "user-1"}


async def test_answers_401_without_a_token_or_for_a_bad_one(
    client: httpx.AsyncClient, issuer: FakeIssuer
) -> None:
    metadata = f'resource_metadata="{API_URL}/.well-known/oauth-protected-resource"'
    missing = await client.get("/orders")
    assert missing.status_code == 401
    assert missing.headers["www-authenticate"] == f'Bearer scope="orders:read", {metadata}'
    assert missing.json()["error"] == "missing_token"
    bad = await client.get(
        "/orders", headers={"Authorization": f"Bearer {issuer.access_token(forge=True)}"}
    )
    assert bad.status_code == 401
    assert bad.headers["www-authenticate"].startswith('Bearer error="invalid_token"')


async def test_needs_a_routes_scopes_and_its_routers(
    client: httpx.AsyncClient, issuer: FakeIssuer
) -> None:
    reader = issuer.access_token({"scope": "orders:read"})
    response = await client.post("/orders", headers={"Authorization": f"Bearer {reader}"})
    assert response.status_code == 403
    assert response.json() == {
        "error": "insufficient_scope",
        "error_description": "The access token lacks: orders:write.",
    }
    assert 'scope="orders:write"' in response.headers["www-authenticate"]
    writer = issuer.access_token({"scope": "orders:write"})
    response = await client.post("/orders", headers={"Authorization": f"Bearer {writer}"})
    assert response.status_code == 403
    assert 'scope="orders:read"' in response.headers["www-authenticate"]
    both = issuer.access_token({"scope": "orders:read orders:write"})
    response = await client.post("/orders", headers={"Authorization": f"Bearer {both}"})
    assert response.json() == {"subject": "user-1"}


async def test_answers_503_when_a_token_cant_be_checked(
    client: httpx.AsyncClient, issuer: FakeIssuer
) -> None:
    issuer.discovery_status = 503
    response = await client.get(
        "/orders", headers={"Authorization": f"Bearer {issuer.access_token()}"}
    )
    assert response.status_code == 503


async def test_serves_the_metadata(client: httpx.AsyncClient) -> None:
    response = await client.get("/.well-known/oauth-protected-resource")
    assert response.json()["authorization_servers"] == [ISSUER]
    assert response.headers["access-control-allow-origin"] == "*"
    assert (await client.options("/.well-known/oauth-protected-resource")).status_code == 204
    assert (await client.get("/.well-known/oauth-protected-resource/other")).status_code == 404


async def test_lists_the_bearer_scheme_in_openapi(client: httpx.AsyncClient) -> None:
    schema = (await client.get("/openapi.json")).json()
    assert "HTTPBearer" in schema["components"]["securitySchemes"]
    assert "/.well-known/oauth-protected-resource{path}" not in schema["paths"]


async def test_closes_its_client_with_the_app(app: FastAPI, idp: Idp) -> None:
    async with idp.lifespan(app):
        pass
    assert idp._http._client.is_closed
