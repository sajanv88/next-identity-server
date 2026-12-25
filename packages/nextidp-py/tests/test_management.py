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
    ORGANIZATIONS_ACCOUNTS_SCOPE,
    ORGANIZATIONS_DIRECTORY_SCOPE,
    ORGANIZATIONS_MANAGE_SCOPE,
    READ_SCOPE,
    DirectoryGroup,
    DirectoryToken,
    Management,
    ManagementError,
    SetupLink,
)
from tests.fake_issuer import API_CLIENT_ID, API_CLIENT_SECRET, ISSUER, FakeIssuer, form_of

API = f"{ISSUER}/api/auth/management"
USER_ID = "6f1c1a1e-2b3c-4d5e-8f90-123456789abc"
ORG_ID = "0b6d7e3a-1c2d-4e5f-9a8b-7c6d5e4f3a2b"
EXPIRES = "2026-12-21T10:00:00.000Z"
GROUP_ID = "3c2b1a09-8f7e-4d6c-9b5a-4e3d2c1b0a99"
SCIM_URL = f"{ISSUER}/api/auth/scim/v2"
ENGINEERING: dict[str, object] = {
    "id": GROUP_ID,
    "name": "Engineering",
    "externalId": "ext-engineering",
    "members": 3,
    "createdAt": "2026-12-24T10:00:00.000Z",
    "updatedAt": "2026-12-24T10:00:00.000Z",
}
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


def acme() -> dict[str, object]:
    return {
        "id": ORG_ID,
        "name": "Acme",
        "domains": [
            {
                "domain": "acme.example",
                "verified": False,
                "record": {
                    "name": "_next-identity.acme.example",
                    "value": "next-identity-domain=abc",
                },
            }
        ],
        "requireSso": False,
        "requireTwoFactor": False,
        "createdAt": "2026-12-19T12:00:00.000Z",
    }


@dataclass
class Call:
    method: str
    path: str
    query: dict[str, str]
    body: object
    token: str
    acting_user: str | None = None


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
        self.calls.append(
            Call(
                request.method,
                path,
                dict(request.url.params),
                body,
                token,
                request.headers.get("x-acting-user"),
            )
        )
        if token in self.refused:
            return httpx.Response(401, json={"error": "invalid_token"})
        queued = self.answers.get(path)
        if queued:
            status, answer = queued.pop(0)
            return httpx.Response(status, json=answer)
        if path == "/users":
            return httpx.Response(200, json={"user": self.user(request.url.params.get("email"))})
        if path.startswith("/requests"):
            return self.requests(path)
        if path.startswith("/organizations"):
            return self.organizations(path)
        return httpx.Response(202, json={"request": pending()})

    @staticmethod
    def requests(path: str) -> httpx.Response:
        if path == "/requests":
            return httpx.Response(
                200, json={"requests": [pending()], "page": 1, "pageCount": 1, "total": 1}
            )
        return httpx.Response(200, json={"request": pending(id=path.rsplit("/", maxsplit=1)[-1])})

    def organizations(self, path: str) -> httpx.Response:
        account = self.user("ada@acme.example")
        if path == "/organizations":
            return httpx.Response(201, json={"organization": acme()})
        link = {"url": "https://auth.example.test/setup?token=nsl_x", "expiresAt": EXPIRES}
        by_ending: dict[str, tuple[int, object]] = {
            "/verify-domains": (200, {"organization": acme(), "missing": ["acme.test"]}),
            "/delete": (200, {"deleted": True}),
            "/settings": (
                200,
                {"organization": {**acme(), "requireSso": True, "requireTwoFactor": True}},
            ),
            "/setup-link": (201, link),
            "/setup-link/end": (200, {"ended": 2}),
            "/accounts": (200, {"accounts": [account], "page": 2, "pageCount": 2, "total": 51}),
            "/scim/token/revoke": (200, {"revoked": True}),
            "/scim/token": (201, {"url": SCIM_URL, "token": "scim_x", "expiresAt": EXPIRES}),
            "/scim": (
                200,
                {
                    "url": SCIM_URL,
                    "token": {"createdAt": EXPIRES, "expiresAt": EXPIRES, "lastUsedAt": None},
                },
            ),
            "/members": (
                200,
                {
                    "group": ENGINEERING,
                    "accounts": [account],
                    "page": 1,
                    "pageCount": 1,
                    "total": 1,
                },
            ),
            "/groups": (200, {"groups": [ENGINEERING], "page": 1, "pageCount": 1, "total": 1}),
        }
        for ending, (status, body) in by_ending.items():
            if path.endswith(ending):
                return httpx.Response(status, json=body)
        if "/accounts" in path:
            return httpx.Response(200, json={"account": account})
        return httpx.Response(200, json={"organization": acme()})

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


class TestOrganizations:
    pytestmark = pytest.mark.anyio

    async def test_manages_the_platforms_organizations_naming_who_asked(
        self, issuer: FakeIssuer, api: FakeManagement
    ) -> None:
        async with AsyncManagement(**SETTINGS) as management:  # type: ignore[arg-type]
            organizations = management.organizations
            made = await organizations.create(
                ORG_ID, "Acme", domains=["acme.example"], acting_user="platform-user-7"
            )
            assert made.domains[0].record_name == "_next-identity.acme.example"
            assert made.created_at == datetime(2026, 12, 19, 12, tzinfo=UTC)
            await organizations.rename(ORG_ID, "Acme Inc.")
            await organizations.set_domains(ORG_ID, ["acme.example", "acme.test"])
            check = await organizations.verify_domains(ORG_ID)
            assert check.missing == ("acme.test",)
            assert await organizations.get(ORG_ID) == made
            assert not made.require_sso
            changed = await organizations.settings(
                ORG_ID, require_sso=True, require_two_factor=True
            )
            assert changed.require_sso
            assert changed.require_two_factor
            link = await organizations.setup_link(ORG_ID, acting_user="platform-user-7")
            assert link == SetupLink(
                url="https://auth.example.test/setup?token=nsl_x",
                expires_at=datetime(2026, 12, 21, 10, tzinfo=UTC),
            )
            assert await organizations.end_setup_links(ORG_ID) == 2
            deleted = await organizations.delete(ORG_ID)
            assert deleted
        base = f"/organizations/{ORG_ID}"
        assert [(call.method, call.path, call.body, call.acting_user) for call in api.calls] == [
            (
                "POST",
                "/organizations",
                {"id": ORG_ID, "name": "Acme", "domains": ["acme.example"]},
                "platform-user-7",
            ),
            ("POST", f"{base}/rename", {"name": "Acme Inc."}, None),
            ("POST", f"{base}/domains", {"domains": ["acme.example", "acme.test"]}, None),
            ("POST", f"{base}/verify-domains", {}, None),
            ("GET", base, None, None),
            ("POST", f"{base}/settings", {"requireSso": True, "requireTwoFactor": True}, None),
            ("POST", f"{base}/setup-link", {}, "platform-user-7"),
            ("POST", f"{base}/setup-link/end", {}, None),
            ("POST", f"{base}/delete", {}, None),
        ]
        assert [form["scope"] for form in asked(issuer)] == [ORGANIZATIONS_MANAGE_SCOPE]

    async def test_answers_none_for_what_it_doesnt_have(
        self, issuer: FakeIssuer, api: FakeManagement
    ) -> None:
        del issuer
        base = f"/organizations/{ORG_ID}"
        missing = (404, {"error": "not_found"})
        for path in (base, f"{base}/delete", f"{base}/accounts/lookup", f"{base}/accounts"):
            api.answers[path] = [missing]
        async with AsyncManagement(**SETTINGS) as management:  # type: ignore[arg-type]
            organizations = management.organizations
            assert await organizations.get(ORG_ID) is None
            deleted = await organizations.delete(ORG_ID)
            assert not deleted
            assert await organizations.find_account(ORG_ID, email="bo@elsewhere.example") is None
            with pytest.raises(ManagementError) as gone:
                await organizations.accounts(ORG_ID)
            assert gone.value.refusal == "not_found"
            with pytest.raises(TypeError):
                await organizations.find_account(ORG_ID)

    async def test_acts_on_managed_accounts_at_once(
        self, issuer: FakeIssuer, api: FakeManagement
    ) -> None:
        async with AsyncManagement(**SETTINGS) as management:  # type: ignore[arg-type]
            organizations = management.organizations
            page = await organizations.accounts(ORG_ID, page=2)
            assert (page.page, page.page_count, page.total) == (2, 2, 51)
            assert page.accounts[0].email == "ada@acme.example"
            found = await organizations.find_account(ORG_ID, user_id=USER_ID)
            assert found is not None
            acting = "platform-user-7"
            until = datetime(2027, 1, 3, tzinfo=UTC)
            await organizations.sign_out(ORG_ID, USER_ID, acting_user=acting)
            await organizations.disable(
                ORG_ID, USER_ID, until=until, reason="Left", acting_user=acting
            )
            await organizations.enable(ORG_ID, USER_ID, acting_user=acting)
            reset = await organizations.reset_two_factor(ORG_ID, USER_ID, acting_user=acting)
            assert reset.id == USER_ID
        base = f"/organizations/{ORG_ID}/accounts"
        assert api.calls[0].query == {"page": "2"}
        assert api.calls[1].query == {"id": USER_ID}
        assert [(call.path, call.body, call.acting_user) for call in api.calls[2:]] == [
            (f"{base}/sign-out", {"userId": USER_ID}, acting),
            (
                f"{base}/disable",
                {"userId": USER_ID, "until": "2027-01-03T00:00:00Z", "reason": "Left"},
                acting,
            ),
            (f"{base}/enable", {"userId": USER_ID}, acting),
            (f"{base}/reset-two-factor", {"userId": USER_ID}, acting),
        ]
        assert [form["scope"] for form in asked(issuer)] == [ORGANIZATIONS_ACCOUNTS_SCOPE]

    async def test_names_a_refusal_and_refuses_an_acting_user_it_couldnt_send(
        self, issuer: FakeIssuer, api: FakeManagement
    ) -> None:
        del issuer
        api.answers["/organizations"] = [(403, {"error": "not_the_platform"})]
        async with AsyncManagement(**SETTINGS) as management:  # type: ignore[arg-type]
            organizations = management.organizations
            with pytest.raises(ManagementError) as refused:
                await organizations.create(ORG_ID, "Acme")
            assert (refused.value.refusal, refused.value.status) == ("not_the_platform", 403)
            with pytest.raises(IdpError) as bad:
                await organizations.sign_out(ORG_ID, USER_ID, acting_user="ada\r\nx-evil: 1")
            assert bad.value.code == "misconfigured"
        assert len(api.calls) == 1


class TestDirectory:
    pytestmark = pytest.mark.anyio

    async def test_reads_and_changes_directory_sync_with_its_scope(
        self, issuer: FakeIssuer, api: FakeManagement
    ) -> None:
        async with AsyncManagement(**SETTINGS) as management:  # type: ignore[arg-type]
            organizations = management.organizations
            sync = await organizations.directory(ORG_ID)
            assert sync is not None
            assert sync.url == SCIM_URL
            assert sync.token is not None
            assert sync.token.last_used_at is None
            made = await organizations.directory_token(ORG_ID, acting_user="platform-user-7")
            assert (made.url, made.token) == (SCIM_URL, "scim_x")
            assert await organizations.revoke_directory_token(ORG_ID) is True
            api.answers[f"/organizations/{ORG_ID}/scim"] = [(404, {"error": "not_found"})]
            assert await organizations.directory(ORG_ID) is None
        base = f"/organizations/{ORG_ID}"
        assert [(c.method, c.path, c.acting_user) for c in api.calls][:3] == [
            ("GET", f"{base}/scim", None),
            ("POST", f"{base}/scim/token", "platform-user-7"),
            ("POST", f"{base}/scim/token/revoke", None),
        ]
        assert [form["scope"] for form in asked(issuer)] == [ORGANIZATIONS_DIRECTORY_SCOPE]

    async def test_asks_for_a_setup_link_with_directory_sync(
        self, issuer: FakeIssuer, api: FakeManagement
    ) -> None:
        async with AsyncManagement(**SETTINGS) as management:  # type: ignore[arg-type]
            await management.organizations.setup_link(ORG_ID, directory_sync=True)
        assert [c.path for c in api.calls] == [f"/organizations/{ORG_ID}/setup-link"]
        assert [sorted(form["scope"].split()) for form in asked(issuer)] == [
            sorted([ORGANIZATIONS_MANAGE_SCOPE, ORGANIZATIONS_DIRECTORY_SCOPE])
        ]

    async def test_reads_the_groups_its_directory_pushed(
        self, issuer: FakeIssuer, api: FakeManagement
    ) -> None:
        base = f"/organizations/{ORG_ID}"
        async with AsyncManagement(**SETTINGS) as management:  # type: ignore[arg-type]
            organizations = management.organizations
            page = await organizations.groups(ORG_ID, page=2)
            assert page.groups == (
                DirectoryGroup(
                    id=GROUP_ID,
                    name="Engineering",
                    external_id="ext-engineering",
                    members=3,
                    created_at=datetime(2026, 12, 24, 10, tzinfo=UTC),
                    updated_at=datetime(2026, 12, 24, 10, tzinfo=UTC),
                ),
            )
            members = await organizations.group_members(ORG_ID, GROUP_ID)
            assert members is not None
            assert members.accounts[0].email == "ada@acme.example"
            groups = await organizations.account_groups(ORG_ID, USER_ID)
            assert groups is not None
            assert [group.name for group in groups] == ["Engineering"]
            for path in (f"{base}/groups/{GROUP_ID}/members", f"{base}/accounts/{USER_ID}/groups"):
                api.answers[path] = [(404, {"error": "not_found"})]
            assert await organizations.group_members(ORG_ID, GROUP_ID) is None
            assert await organizations.account_groups(ORG_ID, USER_ID) is None
            api.answers[f"{base}/groups"] = [(404, {"error": "not_found"})]
            with pytest.raises(ManagementError) as missing:
                await organizations.groups(ORG_ID)
            assert missing.value.refusal == "not_found"
        assert api.calls[0].query == {"page": "2"}
        assert [c.path for c in api.calls[1:3]] == [
            f"{base}/groups/{GROUP_ID}/members",
            f"{base}/accounts/{USER_ID}/groups",
        ]
        assert [form["scope"] for form in asked(issuer)] == [ORGANIZATIONS_ACCOUNTS_SCOPE]


class TestSafety:
    pytestmark = pytest.mark.anyio

    async def test_refuses_an_id_that_would_move_the_call_to_another_path(
        self, api: FakeManagement
    ) -> None:
        async with AsyncManagement(**SETTINGS) as management:  # type: ignore[arg-type]
            for bad in ("", ".", ".."):
                with pytest.raises(IdpError) as refused:
                    await management.organizations.account_groups(ORG_ID, bad)
                assert refused.value.code == "misconfigured"
                with pytest.raises(IdpError):
                    await management.request(bad)
        assert api.calls == []

    def test_keeps_a_new_directory_token_out_of_its_repr(self) -> None:
        made = DirectoryToken(
            url=SCIM_URL, token="scim_secret_value", expires_at=datetime(2027, 1, 1, tzinfo=UTC)
        )
        assert "scim_secret_value" not in repr(made)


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
            organization = accounts.organizations.create(ORG_ID, "Acme", acting_user="ops")
            assert organization.name == "Acme"
            assert accounts.organizations.disable(ORG_ID, USER_ID).email == "ada@acme.example"
            assert accounts.organizations.directory_token(ORG_ID).token == "scim_x"
            assert accounts.organizations.groups(ORG_ID).total == 1
        assert [form["scope"] for form in asked(issuer)] == [
            READ_SCOPE,
            MANAGE_SCOPE,
            ORGANIZATIONS_MANAGE_SCOPE,
            ORGANIZATIONS_ACCOUNTS_SCOPE,
            ORGANIZATIONS_DIRECTORY_SCOPE,
        ]
