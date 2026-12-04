"""nextidp.management against a fake management API in front of the fake auth server."""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from datetime import UTC, datetime

import httpx
import pytest

from nextidp import IdpError
from nextidp.aio import Idp
from nextidp.aio import Management as AsyncManagement
from nextidp.management import (
    MANAGE_SCOPE,
    READ_SCOPE,
    Management,
    ManagementError,
)
from tests.fake_issuer import API_CLIENT_ID, API_CLIENT_SECRET, ISSUER, FakeIssuer, form_of

API = f"{ISSUER}/api/auth/management"
USER_ID = "6f1c1a1e-2b3c-4d5e-8f90-123456789abc"
SETTINGS: dict[str, object] = {
    "issuer": ISSUER,
    "client_id": API_CLIENT_ID,
    "client_secret": API_CLIENT_SECRET,
    "env": {},
}


def pending(**overrides: object) -> dict[str, object]:
    return {
        "id": "req-1",
        "action": "user.disable",
        "userId": USER_ID,
        "status": "pending",
        "until": None,
        "note": None,
        "problem": None,
        "createdAt": "2026-12-04T12:00:00.000Z",
        "expiresAt": "2026-12-11T12:00:00.000Z",
        "decidedAt": None,
        **overrides,
    }


@dataclass
class Call:
    method: str
    path: str
    query: dict[str, str]
    body: object
    token: str


@dataclass
class FakeManagement:
    calls: list[Call] = field(default_factory=list)
    answers: dict[str, list[tuple[int, object]]] = field(default_factory=dict)
    refused: set[str] = field(default_factory=set)
    unreachable: bool = False

    def __call__(self, request: httpx.Request) -> httpx.Response:
        if self.unreachable:
            raise httpx.ConnectError("unreachable", request=request)
        path = request.url.path.removeprefix("/api/auth/management")
        token = request.headers.get("authorization", "").removeprefix("Bearer ")
        body = json.loads(request.content) if request.content else None
        self.calls.append(Call(request.method, path, dict(request.url.params), body, token))
        if token in self.refused:
            return httpx.Response(401, json={"error": "invalid_token"})
        queued = self.answers.get(path)
        if queued:
            status, answer = queued.pop(0)
            return httpx.Response(status, json=answer)
        if path == "/users":
            return httpx.Response(200, json={"user": self.user(request.url.params.get("email"))})
        if path.startswith("/requests/"):
            return httpx.Response(200, json={"request": pending(id=path.split("/")[-1])})
        if path == "/requests":
            return httpx.Response(
                200, json={"requests": [pending()], "page": 1, "pageCount": 1, "total": 1}
            )
        return httpx.Response(202, json={"request": pending()})

    @staticmethod
    def user(email: str | None) -> dict[str, object]:
        return {
            "id": USER_ID,
            "email": email or "ada@example.com",
            "name": "Ada Lovelace",
            "emailVerified": True,
            "status": "disabled",
            "disabledUntil": "2027-01-03T00:00:00.000Z",
            "twoFactorEnabled": False,
            "createdAt": "2026-10-03T09:12:00.000Z",
            "lastActiveAt": None,
        }


@pytest.fixture
def api(issuer: FakeIssuer) -> FakeManagement:
    fake = FakeManagement()
    issuer.router.route(url__startswith=API).mock(side_effect=fake)
    return fake


def asked(issuer: FakeIssuer) -> list[dict[str, str]]:
    return [
        form
        for form in (form_of(request) for request in issuer.calls("token"))
        if form["grant_type"] == "client_credentials"
    ]


class TestAsync:
    pytestmark = pytest.mark.anyio

    async def test_looks_an_account_up_with_a_read_token_for_the_api(
        self, issuer: FakeIssuer, api: FakeManagement
    ) -> None:
        async with AsyncManagement(**SETTINGS) as accounts:  # type: ignore[arg-type]
            user = await accounts.find_user(email="ada@example.com")
            assert user is not None
            assert user.name == "Ada Lovelace"
            assert user.email_verified
            assert user.disabled_until == datetime(2027, 1, 3, tzinfo=UTC)
            assert api.calls[0].query == {"email": "ada@example.com"}
            api.answers["/users"] = [(404, {"error": "not_found"})]
            assert await accounts.find_user(user_id=USER_ID) is None
        [form] = asked(issuer)
        assert form["scope"] == READ_SCOPE
        assert form["resource"] == API

    async def test_asks_for_changes_that_wait_for_an_admin(
        self, issuer: FakeIssuer, api: FakeManagement
    ) -> None:
        async with AsyncManagement(**SETTINGS) as accounts:  # type: ignore[arg-type]
            until = datetime(2027, 1, 3, tzinfo=UTC)
            request = await accounts.disable(USER_ID, until=until, reason="Chargeback")
            assert request.status == "pending"
            assert request.expires_at == datetime(2026, 12, 11, 12, tzinfo=UTC)
            await accounts.sign_out(USER_ID)
            await accounts.enable(USER_ID)
            with pytest.raises(IdpError) as naive:
                await accounts.disable(USER_ID, until=datetime(2027, 1, 3))  # noqa: DTZ001
            assert naive.value.code == "misconfigured"
        assert [(call.path, call.body) for call in api.calls] == [
            (
                "/users/disable",
                {"userId": USER_ID, "until": "2027-01-03T00:00:00Z", "reason": "Chargeback"},
            ),
            ("/users/sign-out", {"userId": USER_ID}),
            ("/users/enable", {"userId": USER_ID}),
        ]
        assert [form["scope"] for form in asked(issuer)] == [MANAGE_SCOPE]

    async def test_checks_back_on_one_request_or_lists_them(
        self, issuer: FakeIssuer, api: FakeManagement
    ) -> None:
        del issuer
        async with AsyncManagement(**SETTINGS) as accounts:  # type: ignore[arg-type]
            found = await accounts.request("req-9")
            assert found is not None
            assert found.id == "req-9"
            api.answers["/requests/gone"] = [(404, {"error": "not_found"})]
            assert await accounts.request("gone") is None
            page = await accounts.requests(
                status="approved",
                user_id=USER_ID,
                since="2026-12-01T00:00:00+00:00",
                page=2,
            )
            assert page.total == 1
            assert page.requests[0].user_id == USER_ID
            assert api.calls[-1].query == {
                "status": "approved",
                "userId": USER_ID,
                "since": "2026-12-01T00:00:00Z",
                "page": "2",
            }

    async def test_names_a_refusal_without_the_token(
        self, issuer: FakeIssuer, api: FakeManagement
    ) -> None:
        del issuer
        api.answers["/users/enable"] = [
            (409, {"error": "disabled_by_admin", "error_description": "An admin disabled it."})
        ]
        async with AsyncManagement(**SETTINGS) as accounts:  # type: ignore[arg-type]
            with pytest.raises(ManagementError) as refused:
                await accounts.enable(USER_ID)
        error = refused.value
        assert (error.code, error.refusal, error.status) == (
            "management_refused",
            "disabled_by_admin",
            409,
        )
        assert "An admin disabled it." in error.message
        assert api.calls[0].token not in error.message

    async def test_renews_a_refused_token_once(
        self, issuer: FakeIssuer, api: FakeManagement
    ) -> None:
        async with AsyncManagement(**SETTINGS) as accounts:  # type: ignore[arg-type]
            await accounts.sign_out(USER_ID)
            api.refused.add(api.calls[0].token)
            await accounts.sign_out(USER_ID)
            assert len(asked(issuer)) == 2
            assert api.calls[-1].token != api.calls[0].token

    async def test_shares_an_idp_and_says_when_the_api_doesnt_answer(
        self, issuer: FakeIssuer, api: FakeManagement
    ) -> None:
        del issuer
        async with Idp(**SETTINGS) as idp:  # type: ignore[arg-type]
            accounts = AsyncManagement(idp)
            await accounts.find_user(user_id=USER_ID)
            api.unreachable = True
            with pytest.raises(IdpError) as failed:
                await accounts.find_user(user_id=USER_ID)
            assert failed.value.code == "management_unavailable"
            assert failed.value.__cause__ is None
            await accounts.aclose()

    async def test_checks_its_settings_on_first_use(self, issuer: FakeIssuer) -> None:
        del issuer
        missing = AsyncManagement(issuer=ISSUER, client_id=API_CLIENT_ID, env={})
        with pytest.raises(IdpError) as failed:
            await missing.request("req-1")
        assert failed.value.code == "misconfigured"
        with pytest.raises(IdpError):
            AsyncManagement(url="ftp://x", **SETTINGS).url  # type: ignore[arg-type]  # noqa: B018
        with pytest.raises(TypeError):
            await AsyncManagement(**SETTINGS).find_user()  # type: ignore[arg-type]


class TestSync:
    def test_does_the_same_without_asyncio(self, issuer: FakeIssuer, api: FakeManagement) -> None:
        with Management(**SETTINGS) as accounts:  # type: ignore[arg-type]
            user = accounts.find_user(email="ada@example.com")
            assert user is not None
            request = accounts.disable(USER_ID, reason="Chargeback")
            assert request.status == "pending"
            page = accounts.requests(status="pending")
            assert page.page_count == 1
            api.answers["/users/sign-out"] = [(429, {"error": "too_many_pending"})]
            with pytest.raises(ManagementError) as refused:
                accounts.sign_out(USER_ID)
            assert refused.value.refusal == "too_many_pending"
        assert [form["scope"] for form in asked(issuer)] == [READ_SCOPE, MANAGE_SCOPE]
