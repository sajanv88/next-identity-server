"""The synchronous ``nextidp.Idp``, generated from the async one: its own threads and locks."""

from __future__ import annotations

import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import httpx
import pytest

from nextidp import Idp, IdpError
from tests.fake_issuer import API_CLIENT_ID, API_CLIENT_SECRET, API_URL, ISSUER, FakeIssuer

ROOT = Path(__file__).resolve().parent.parent


def idp() -> Idp:
    return Idp(
        issuer=ISSUER,
        audience=API_URL,
        client_id=API_CLIENT_ID,
        client_secret=API_CLIENT_SECRET,
        resource=API_URL,
        env={},
    )


def test_the_generated_code_is_current() -> None:
    script = ROOT / "scripts" / "generate_sync.py"
    result = subprocess.run(  # noqa: S603
        [sys.executable, str(script), "--check"], capture_output=True, text=True, check=False
    )
    assert result.returncode == 0, result.stderr


def test_checks_jwt_and_opaque_tokens(issuer: FakeIssuer) -> None:
    with idp() as client:
        assert client.verify_access_token(issuer.access_token()).subject == "user-1"
        opaque = issuer.opaque_token(aud=API_URL)
        assert client.verify_bearer(f"Bearer {opaque}").subject == "user-1"
        with pytest.raises(IdpError) as caught:
            client.verify_access_token(issuer.access_token(), scopes=["orders:write"])
        assert caught.value.code == "insufficient_scope"


def test_shares_one_service_token_between_threads(issuer: FakeIssuer) -> None:
    issuer.slow_token_endpoint(0.05, threads=True)
    client = idp()
    with ThreadPoolExecutor(max_workers=8) as pool:
        tokens = set(pool.map(lambda _: client.service_token(), range(16)))
    assert len(tokens) == 1
    assert len(issuer.calls("token")) == 1


def test_exchanges_a_token(issuer: FakeIssuer) -> None:
    subject = issuer.access_token()
    client = idp()
    exchanged = client.exchange_token(subject, resource="https://orders.example.test")
    assert client.exchange_token(subject, resource="https://orders.example.test") == exchanged


def test_puts_the_service_token_on_an_httpx_client(issuer: FakeIssuer) -> None:
    api = issuer.router.get(f"{API_URL}/orders").mock(
        side_effect=[httpx.Response(401), httpx.Response(200)]
    )
    with httpx.Client(auth=idp().service_token_auth()) as http:
        assert http.get(f"{API_URL}/orders").status_code == 200
    assert api.call_count == 2
    assert len(issuer.calls("token")) == 2


@pytest.mark.anyio
async def test_refuses_the_wrong_kind_of_client() -> None:
    async with httpx.AsyncClient(auth=idp().service_token_auth()) as http:
        with pytest.raises(TypeError, match=r"nextidp\.aio"):
            await http.get(f"{API_URL}/orders")
