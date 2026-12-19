from __future__ import annotations

from typing import TYPE_CHECKING
from urllib.parse import parse_qs, urlencode, urlsplit

import anyio
import httpx
import pytest

from nextidp import IdpError
from nextidp.aio import Idp
from tests.fake_issuer import (
    APP_BASIC,
    APP_URL,
    CLIENT_ID,
    CLIENT_SECRET,
    ISSUER,
    SECRET,
    Browser,
    FakeIssuer,
    form_of,
    location,
)

if TYPE_CHECKING:
    from nextidp._web import WebResponse
    from tests.conftest import Clock

pytestmark = [pytest.mark.anyio, pytest.mark.usefixtures("issuer")]

SESSION = "__Host-nextidp.session"
FLOW = "__Host-nextidp.flow"


def app(**options: object) -> Idp:
    settings: dict[str, object] = {
        "issuer": ISSUER,
        "client_id": CLIENT_ID,
        "app_url": APP_URL,
        "secret": SECRET,
        "env": {},
        **options,
    }
    return Idp(**settings)  # type: ignore[arg-type]


def query(url: str) -> dict[str, str]:
    return {name: values[0] for name, values in parse_qs(urlsplit(url).query).items()}


async def start(idp: Idp, browser: Browser, path: str | None = None) -> WebResponse:
    login = path or idp.sign_in_path()
    return browser.take(await idp.handle(browser.get(f"{APP_URL}{login}")))


async def finish(
    idp: Idp,
    issuer: FakeIssuer,
    browser: Browser,
    authorize: str,
    *,
    sub: str = "user-1",
    nonce: str | None = None,
) -> WebResponse:
    params = query(authorize)
    state = (
        issuer.pushed[params["request_uri"]]["state"]
        if "request_uri" in params
        else params["state"]
    )
    code = issuer.issue_code(authorize, sub, nonce)
    callback = f"{APP_URL}/auth/callback?{urlencode({'code': code, 'state': state})}"
    return browser.take(await idp.handle(browser.get(callback)))


async def signed_in(
    idp: Idp, issuer: FakeIssuer, browser: Browser, return_to: str | None = None
) -> WebResponse:
    login = await start(idp, browser, idp.sign_in_path(return_to))
    return await finish(idp, issuer, browser, location(login))


def refreshes(issuer: FakeIssuer) -> list[httpx.Request]:
    return [
        call for call in issuer.calls("token") if form_of(call)["grant_type"] == "refresh_token"
    ]


class TestSigningIn:
    async def test_sends_the_browser_to_authorize_with_pkce_a_state_and_a_nonce(
        self, issuer: FakeIssuer
    ) -> None:
        browser = Browser()
        response = await start(app(), browser)
        assert response.status == 302
        authorize = location(response)
        assert authorize.startswith(f"{ISSUER}/authorize?")
        params = query(authorize)
        assert params["response_type"] == "code"
        assert params["client_id"] == CLIENT_ID
        assert params["redirect_uri"] == f"{APP_URL}/auth/callback"
        assert params["scope"] == "openid profile email offline_access"
        assert params["code_challenge_method"] == "S256"
        assert all(params[name] for name in ("state", "nonce", "code_challenge"))
        assert FLOW in browser.cookies
        assert not issuer.calls("par")

    async def test_finishes_with_a_session_back_where_it_started(self, issuer: FakeIssuer) -> None:
        idp, browser = app(), Browser()
        response = await signed_in(idp, issuer, browser, "/orders?page=2")
        assert location(response) == f"{APP_URL}/orders?page=2"
        assert FLOW not in browser.cookies
        session = await idp.get_session(browser.header)
        assert session is not None
        assert (session.user.id, session.user.email, session.user.name) == (
            "user-1",
            "user-1@example.test",
            "Pat",
        )
        assert session.can_refresh
        assert session.access_token not in repr(session)

    @pytest.mark.parametrize("return_to", [None, "//evil.example", "https://evil.example/x"])
    async def test_lands_on_after_sign_in_and_never_leaves_the_app(
        self, issuer: FakeIssuer, return_to: str | None
    ) -> None:
        idp = app(after_sign_in="/home")
        login = await start(
            idp, Browser(), "/auth/login" + (f"?returnTo={return_to}" if return_to else "")
        )
        browser = Browser()
        browser.cookies.update(
            dict(cookie.split(";", 1)[0].split("=", 1) for cookie in login.set_cookies)
        )
        response = await finish(idp, issuer, browser, location(login))
        assert location(response) == f"{APP_URL}/home"

    async def test_a_confidential_client_authenticates_with_basic_a_public_one_by_id(
        self, issuer: FakeIssuer
    ) -> None:
        await signed_in(app(client_secret=CLIENT_SECRET), issuer, Browser())
        confidential = issuer.calls("token")[-1]
        assert confidential.headers["authorization"] == APP_BASIC
        assert "client_id" not in form_of(confidential)
        await signed_in(app(), issuer, Browser())
        public = issuer.calls("token")[-1]
        assert "authorization" not in public.headers
        assert form_of(public)["client_id"] == CLIENT_ID


class TestTheCallbackRefuses:
    async def callback(self, idp: Idp, browser: Browser, query_string: str) -> WebResponse:
        return browser.take(
            await idp.handle(browser.get(f"{APP_URL}/auth/callback?{query_string}"))
        )

    async def test_an_answer_without_this_browsers_sign_in_cookie(self) -> None:
        response = await self.callback(app(), Browser(), "code=x&state=y")
        assert location(response) == f"{APP_URL}/?error=expired"

    async def test_another_state_and_clears_the_sign_in_cookie(self) -> None:
        idp, browser = app(), Browser()
        await start(idp, browser)
        response = await self.callback(idp, browser, "code=x&state=forged")
        assert location(response) == f"{APP_URL}/?error=state_mismatch"
        assert FLOW not in browser.cookies

    async def test_deny_on_the_auth_server_goes_to_error_path(self) -> None:
        idp, browser = app(error_path="/signed-out"), Browser()
        state = query(location(await start(idp, browser)))["state"]
        response = await self.callback(idp, browser, f"error=access_denied&state={state}")
        assert location(response) == f"{APP_URL}/signed-out?error=access_denied"

    async def test_a_refused_code(self, issuer: FakeIssuer) -> None:
        idp, browser = app(), Browser()
        state = query(location(await start(idp, browser)))["state"]
        response = await self.callback(idp, browser, f"code=unknown&state={state}")
        assert location(response) == f"{APP_URL}/?error=token_failed"
        assert not issuer.codes

    @pytest.mark.parametrize("problem", ["forged", "azp", "nonce"])
    async def test_an_id_token_that_doesnt_check_out(
        self, issuer: FakeIssuer, problem: str
    ) -> None:
        idp, browser = app(), Browser()
        authorize = location(await start(idp, browser))
        if problem == "forged":
            issuer.forge_id_tokens = True
        if problem == "azp":
            issuer.extra_claims = {"aud": [CLIENT_ID, "other"], "azp": "other"}
        response = await finish(
            idp, issuer, browser, authorize, nonce="another" if problem == "nonce" else None
        )
        assert location(response) == f"{APP_URL}/?error=invalid_id_token"
        assert SESSION not in browser.cookies


class TestTheSession:
    async def test_is_none_without_a_cookie_with_another_secret_or_altered(
        self, issuer: FakeIssuer
    ) -> None:
        idp, browser = app(), Browser()
        assert await idp.get_session(None) is None
        await signed_in(idp, issuer, browser)
        other = app(secret="another secret that is at least thirty-two characters")
        assert await other.get_session(browser.header) is None
        sealed = browser.cookies[SESSION]
        altered = f"{SESSION}={sealed[:-4]}AAAA"
        assert await idp.get_session(altered) is None

    async def test_survives_a_secret_rotation(self, issuer: FakeIssuer) -> None:
        browser = Browser()
        await signed_in(app(), issuer, browser)
        rotated = app(secret=["a brand new secret of thirty-two characters or more", SECRET])
        assert await rotated.get_session(browser.header) is not None

    async def test_is_split_across_cookies_when_too_big_and_read_back_whole(
        self, issuer: FakeIssuer
    ) -> None:
        issuer.extra_claims = {"groups": ["g" * 40] * 200}
        idp, browser = app(), Browser()
        await signed_in(idp, issuer, browser)
        assert f"{SESSION}.0" in browser.cookies
        assert f"{SESSION}.1" in browser.cookies
        session = await idp.get_session(browser.header)
        assert session is not None
        assert len(session.claims["groups"]) == 200  # type: ignore[arg-type]

    async def test_reads_settings_only_when_first_used(self) -> None:
        idp = Idp(env={})
        with pytest.raises(IdpError) as caught:
            _ = idp.config
        assert caught.value.code == "misconfigured"


class TestRefreshing:
    async def test_post_refresh_rotates_the_refresh_token_and_returns(
        self, issuer: FakeIssuer
    ) -> None:
        idp, browser = app(), Browser()
        await signed_in(idp, issuer, browser)
        before = set(issuer.refresh_tokens)
        response = browser.take(
            await idp.handle(browser.post(f"{APP_URL}/auth/refresh", {"returnTo": "/me"}))
        )
        assert location(response) == f"{APP_URL}/me"
        assert set(issuer.refresh_tokens).isdisjoint(before)
        assert await idp.get_session(browser.header) is not None

    async def test_refuses_a_post_from_another_site(self, issuer: FakeIssuer) -> None:
        idp, browser = app(), Browser()
        await signed_in(idp, issuer, browser)
        evil = browser.post(f"{APP_URL}/auth/refresh", origin="https://evil.example")
        assert (await idp.handle(evil)).status == 403
        no_origin = browser.post(f"{APP_URL}/auth/logout")
        headers = {name: value for name, value in no_origin.headers.items() if name != "origin"}
        stripped = type(no_origin)("POST", no_origin.url, headers, no_origin.body)
        assert (await idp.handle(stripped)).status == 403

    async def test_ends_the_session_on_a_new_id_token_for_someone_else(
        self, issuer: FakeIssuer
    ) -> None:
        idp, browser = app(), Browser()
        await signed_in(idp, issuer, browser)
        issuer.refresh_id_token_sub = "someone-else"
        response = browser.take(await idp.handle(browser.post(f"{APP_URL}/auth/refresh")))
        assert location(response) == f"{APP_URL}/?error=refresh_failed"

    async def test_refresh_if_needed_leaves_a_fresh_token_and_refreshes_an_expiring_one(
        self, issuer: FakeIssuer, clock: Clock
    ) -> None:
        idp, browser = app(), Browser()
        await signed_in(idp, issuer, browser)
        fresh = await idp.refresh_if_needed(browser.header)
        assert fresh.set_cookies == []
        clock.advance(560)
        refreshed = await idp.refresh_if_needed(browser.header)
        assert refreshed.session is not None
        assert refreshed.set_cookies
        assert refreshed.cookie_header is not None
        assert SESSION in refreshed.cookie_header
        refreshed_tokens = [
            c for c in issuer.calls("token") if form_of(c)["grant_type"] == "refresh_token"
        ]
        assert len(refreshed_tokens) == 1

    async def test_shares_one_refresh_between_requests_with_the_same_token(
        self, issuer: FakeIssuer, clock: Clock
    ) -> None:
        idp, browser = app(), Browser()
        await signed_in(idp, issuer, browser)
        clock.advance(560)
        issuer.slow_token_endpoint(0.05)
        results: list[bool] = []

        async def refresh() -> None:
            results.append((await idp.refresh_if_needed(browser.header)).session is not None)

        async with anyio.create_task_group() as group:
            for _ in range(4):
                group.start_soon(refresh)
        assert results == [True] * 4
        refreshes = [
            c for c in issuer.calls("token") if form_of(c)["grant_type"] == "refresh_token"
        ]
        assert len(refreshes) == 1

    async def test_keeps_the_session_when_the_server_is_down_and_ends_it_on_a_refusal(
        self, issuer: FakeIssuer, clock: Clock
    ) -> None:
        idp, browser = app(), Browser()
        await signed_in(idp, issuer, browser)
        clock.advance(560)
        issuer.token_failure = (503, "temporarily_unavailable")
        down = await idp.refresh_if_needed(browser.header)
        assert down.session is not None
        assert down.set_cookies == []
        issuer.token_failure = (400, "invalid_grant")
        refused = await idp.refresh_if_needed(browser.header)
        assert refused.session is None
        assert any("Max-Age=0" in cookie for cookie in refused.set_cookies)


class TestSigningOut:
    async def test_revokes_clears_and_goes_to_after_sign_out(self, issuer: FakeIssuer) -> None:
        idp, browser = app(after_sign_out="/bye"), Browser()
        await signed_in(idp, issuer, browser)
        response = browser.take(await idp.handle(browser.post(f"{APP_URL}/auth/logout")))
        assert location(response) == f"{APP_URL}/bye"
        assert SESSION not in browser.cookies
        assert not issuer.refresh_tokens
        assert len(issuer.calls("revoke")) == 1

    async def test_signs_out_of_the_auth_server_too_with_the_id_token_as_hint(
        self, issuer: FakeIssuer
    ) -> None:
        idp, browser = app(), Browser()
        await signed_in(idp, issuer, browser)
        response = await idp.handle(
            browser.post(f"{APP_URL}/auth/logout", {"signOutOfIdp": "true"})
        )
        end = location(response)
        assert end.startswith(f"{ISSUER}/end-session?")
        params = query(end)
        assert params["id_token_hint"]
        assert params["post_logout_redirect_uri"] == f"{APP_URL}/"

    async def test_follows_sign_out_of_idp_by_default_and_a_false_field_wins(
        self, issuer: FakeIssuer
    ) -> None:
        idp, browser = app(sign_out_of_idp=True), Browser()
        await signed_in(idp, issuer, browser)
        kept = await idp.handle(browser.post(f"{APP_URL}/auth/logout", {"signOutOfIdp": "false"}))
        assert location(kept) == f"{APP_URL}/"
        assert location(await idp.handle(browser.post(f"{APP_URL}/auth/logout"))).startswith(ISSUER)


class TestTheRoutes:
    async def test_answer_405_to_the_wrong_method_and_404_to_anything_else(self) -> None:
        idp = app()
        wrong = await idp.handle(Browser().post(f"{APP_URL}/auth/login"))
        assert (wrong.status, dict(wrong.headers)["Allow"]) == (405, "GET")
        assert (await idp.handle(Browser().get(f"{APP_URL}/auth/nothing"))).status == 404

    async def test_answer_500_and_report_the_settings_that_are_wrong(self) -> None:
        reported: list[IdpError] = []
        idp = Idp(issuer=ISSUER, env={}, on_error=reported.append)
        response = await idp.handle(Browser().get(f"{APP_URL}/auth/login"))
        assert response.status == 500
        assert reported[0].code == "misconfigured"
        assert "app_url (IDP_APP_URL) is required" in reported[0].message

    async def test_fetch_userinfo_with_the_access_token(self, issuer: FakeIssuer) -> None:
        idp, browser = app(), Browser()
        await signed_in(idp, issuer, browser)
        session = await idp.get_session(browser.header)
        assert session is not None
        assert (await idp.user_info(session.access_token))["sub"] == "user-1"


class TestPushedAuthorization:
    async def test_true_pushes_every_parameter_and_the_browser_carries_two(
        self, issuer: FakeIssuer
    ) -> None:
        idp, browser = app(pushed_authorization=True), Browser()
        authorize = location(await start(idp, browser))
        assert sorted(query(authorize)) == ["client_id", "request_uri"]
        pushed = form_of(issuer.calls("par")[0])
        assert {"state", "nonce", "code_challenge", "redirect_uri", "scope"} <= set(pushed)
        response = await finish(idp, issuer, browser, authorize)
        assert location(response) == f"{APP_URL}/"

    async def test_authenticates_like_the_token_endpoint(self, issuer: FakeIssuer) -> None:
        await start(app(pushed_authorization=True, client_secret=CLIENT_SECRET), Browser())
        assert issuer.calls("par")[0].headers["authorization"] == APP_BASIC
        await start(app(pushed_authorization=True), Browser())
        assert form_of(issuer.calls("par")[1])["client_id"] == CLIENT_ID

    async def test_answers_503_once_when_refused_without_falling_back(
        self, issuer: FakeIssuer
    ) -> None:
        reported: list[IdpError] = []
        issuer.par_failure = (500, "server_error")
        idp = app(pushed_authorization=True, on_error=reported.append)
        response = await start(idp, Browser())
        assert response.status == 503
        assert len(issuer.calls("par")) == 1
        assert reported[0].code == "pushed_authorization_failed"

    async def test_true_without_the_endpoint_is_503_and_auto_signs_in_the_ordinary_way(
        self, issuer: FakeIssuer
    ) -> None:
        issuer.offers["par"] = False
        assert (await start(app(pushed_authorization=True), Browser())).status == 503
        ordinary = location(await start(app(pushed_authorization="auto"), Browser()))
        assert "state" in query(ordinary)

    async def test_auto_pushes_when_advertised_and_false_never_does(
        self, issuer: FakeIssuer
    ) -> None:
        assert "request_uri" in query(
            location(await start(app(pushed_authorization="auto"), Browser()))
        )
        assert "request_uri" not in query(location(await start(app(), Browser())))
        assert len(issuer.calls("par")) == 1

    def test_refuses_another_value(self) -> None:
        with pytest.raises(IdpError, match="pushed_authorization"):
            _ = app(pushed_authorization="always").config


class TestPrompt:
    async def test_none_by_default_each_value_once_and_nothing_else_from_the_query(self) -> None:
        idp = app()
        assert "prompt" not in query(location(await start(idp, Browser())))
        asked = await start(idp, Browser(), "/auth/login?prompt=login+consent+login&scope=admin")
        params = query(location(asked))
        assert params["prompt"] == "login consent"
        assert params["scope"] == "openid profile email offline_access"
        refused = await start(idp, Browser(), "/auth/login?prompt=none")
        assert "prompt" not in query(location(refused))

    def test_sign_in_path_carries_it_only_when_allowed(self) -> None:
        idp = app()
        assert idp.sign_in_path("/a", prompt="select_account") == (
            "/auth/login?returnTo=%2Fa&prompt=select_account"
        )
        assert idp.sign_in_path(prompt="create", login_hint="new@acme.test") == (
            "/auth/login?prompt=create&login_hint=new%40acme.test"
        )
        assert idp.sign_in_path(prompt="none") == "/auth/login"
        assert idp.sign_in_path(reauthenticate=False) == "/auth/login?reauthenticate=false"

    async def test_after_a_sign_out_asks_for_the_password_once(self, issuer: FakeIssuer) -> None:
        idp, browser = app(reauthenticate_after_sign_out=True), Browser()
        await signed_in(idp, issuer, browser)
        browser.take(await idp.handle(browser.post(f"{APP_URL}/auth/logout")))
        marker = "__Secure-nextidp.signed-out"
        assert marker in browser.cookies
        opted_out = await start(idp, browser, "/auth/login?reauthenticate=false")
        assert "prompt" not in query(location(opted_out))
        assert marker in browser.cookies
        consent = await start(idp, browser, "/auth/login?prompt=consent")
        assert query(location(consent))["prompt"] == "consent"
        assert marker in browser.cookies
        login = await start(idp, browser)
        assert query(location(login))["prompt"] == "login"
        assert marker not in browser.cookies
        assert "prompt" not in query(location(await start(idp, browser)))

    async def test_the_marker_is_scoped_to_base_path_and_plain_over_http(self) -> None:
        idp = Idp(
            issuer=ISSUER,
            client_id=CLIENT_ID,
            app_url="http://localhost:8000",
            secret=SECRET,
            base_path="/oidc",
            reauthenticate_after_sign_out=True,
            env={},
        )
        logout = Browser().post("http://localhost:8000/oidc/logout", origin="http://localhost:8000")
        [cookie] = [c for c in (await idp.handle(logout)).set_cookies if "signed-out" in c]
        assert cookie.startswith("nextidp.signed-out=1")
        assert "Path=/oidc" in cookie
        assert "Secure" not in cookie


class TestLoginHint:
    async def test_passes_on_who_is_signing_in_trimmed(self) -> None:
        signed = await start(app(), Browser(), "/auth/login?login_hint=+ada%40acme.test+")
        assert query(location(signed))["login_hint"] == "ada@acme.test"

    @pytest.mark.parametrize("value", ["", "%20", "a%0Ab", "x" * 255])
    async def test_leaves_out_what_isnt_one(self, value: str) -> None:
        refused = await start(app(), Browser(), f"/auth/login?login_hint={value}")
        assert "login_hint" not in query(location(refused))

    async def test_is_pushed_with_the_rest(self, issuer: FakeIssuer) -> None:
        await start(
            app(pushed_authorization=True), Browser(), "/auth/login?login_hint=ada%40acme.test"
        )
        assert form_of(issuer.calls("par")[0])["login_hint"] == "ada@acme.test"

    def test_sign_in_path_carries_it(self) -> None:
        idp = app()
        assert idp.sign_in_path("/a", login_hint="ada@acme.test") == (
            "/auth/login?returnTo=%2Fa&login_hint=ada%40acme.test"
        )
        assert idp.sign_in_path(login_hint="a\x00b") == "/auth/login"


class TestUiLocales:
    async def test_passes_on_the_languages_best_first_each_once(self) -> None:
        signed = await start(app(), Browser(), "/auth/login?ui_locales=nl-BE+nl+en+nl")
        assert query(location(signed))["ui_locales"] == "nl-BE nl en"

    @pytest.mark.parametrize(
        "value",
        ["", "%20", "nl,en", "nl%20%3Cscript%3E", "x", "nl+" * 11, "nl-" + "a" * 40],
    )
    async def test_leaves_out_what_isnt_one(self, value: str) -> None:
        refused = await start(app(), Browser(), f"/auth/login?ui_locales={value}")
        assert "ui_locales" not in query(location(refused))

    async def test_is_pushed_with_the_rest(self, issuer: FakeIssuer) -> None:
        await start(app(pushed_authorization=True), Browser(), "/auth/login?ui_locales=ta")
        assert form_of(issuer.calls("par")[0])["ui_locales"] == "ta"

    def test_sign_in_path_carries_it_from_a_string_or_a_list(self) -> None:
        idp = app()
        assert idp.sign_in_path("/a", ui_locales="ta") == "/auth/login?returnTo=%2Fa&ui_locales=ta"
        assert idp.sign_in_path(ui_locales=["nl", "en"]) == "/auth/login?ui_locales=nl+en"
        assert idp.sign_in_path(ui_locales="nl;en") == "/auth/login"


class TestOrganization:
    async def test_passes_on_the_organizations_id_lowercased(self) -> None:
        signed = await start(
            app(), Browser(), "/auth/login?organization=5D0C7A52-58A5-4C8E-9A35-2F6F0F7B1C01"
        )
        assert query(location(signed))["organization"] == "5d0c7a52-58a5-4c8e-9a35-2f6f0f7b1c01"

    @pytest.mark.parametrize(
        "value",
        [
            "",
            "acme",
            "5d0c7a52-58a5-4c8e-9a35-2f6f0f7b1c01x",
            "5d0c7a52-58a5-4c8e-9a35-2f6f0f7b1c01%20x",
        ],
    )
    async def test_leaves_out_what_isnt_an_id(self, value: str) -> None:
        refused = await start(app(), Browser(), f"/auth/login?organization={value}")
        assert "organization" not in query(location(refused))

    async def test_is_pushed_with_the_rest(self, issuer: FakeIssuer) -> None:
        await start(
            app(pushed_authorization=True),
            Browser(),
            "/auth/login?organization=5d0c7a52-58a5-4c8e-9a35-2f6f0f7b1c01",
        )
        assert (
            form_of(issuer.calls("par")[0])["organization"]
            == "5d0c7a52-58a5-4c8e-9a35-2f6f0f7b1c01"
        )

    def test_sign_in_path_carries_it(self) -> None:
        idp = app()
        assert idp.sign_in_path("/a", organization="5d0c7a52-58a5-4c8e-9a35-2f6f0f7b1c01") == (
            "/auth/login?returnTo=%2Fa&organization=5d0c7a52-58a5-4c8e-9a35-2f6f0f7b1c01"
        )
        assert idp.sign_in_path(organization="acme") == "/auth/login"


class TestUserinfo:
    async def test_is_off_by_default(self, issuer: FakeIssuer) -> None:
        await signed_in(app(), issuer, Browser())
        assert not issuer.calls("userinfo")

    async def test_wins_over_the_id_token_keeping_an_email_with_its_verification(
        self, issuer: FakeIssuer
    ) -> None:
        issuer.profile_in_id_token = False
        issuer.extra_claims = {"email": "id@example.test", "email_verified": False}
        issuer.userinfo_answer = {
            "sub": "user-1",
            "email": "info@example.test",
            "email_verified": True,
            "name": "Pat Doe",
            "picture": "x" * 2000,
            "address": "secret",
        }
        idp, browser = app(userinfo=True), Browser()
        await signed_in(idp, issuer, browser)
        session = await idp.get_session(browser.header)
        assert session is not None
        user = session.user
        assert (user.email, user.email_verified, user.name, user.picture) == (
            "info@example.test",
            True,
            "Pat Doe",
            None,
        )

    async def test_signs_in_anyway_when_it_fails_or_answers_for_someone_else(
        self, issuer: FakeIssuer
    ) -> None:
        reported: list[IdpError] = []
        issuer.userinfo_status = 500
        idp = app(userinfo=True, on_error=reported.append)
        browser = Browser()
        await signed_in(idp, issuer, browser)
        assert await idp.get_session(browser.header) is not None
        issuer.userinfo_status = 200
        issuer.userinfo_answer = {"sub": "someone-else", "email": "x@example.test"}
        other = Browser()
        await signed_in(idp, issuer, other)
        session = await idp.get_session(other.header)
        assert session is not None
        assert session.user.email == "user-1@example.test"
        assert [error.code for error in reported] == ["userinfo_failed", "userinfo_failed"]


async def test_a_failed_request_never_lets_the_client_secret_out(issuer: FakeIssuer) -> None:
    def fail(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError(f"refused {request.headers['authorization']}", request=request)

    issuer.routes["token"].mock(side_effect=fail)
    reported: list[IdpError] = []
    idp = app(client_secret=CLIENT_SECRET, on_error=reported.append)
    await signed_in(idp, issuer, Browser())
    assert reported[0].code == "token_failed"
    assert reported[0].__cause__ is not None
    assert reported[0].__cause__.__context__ is None
    assert CLIENT_SECRET not in repr(reported[0].__cause__)
