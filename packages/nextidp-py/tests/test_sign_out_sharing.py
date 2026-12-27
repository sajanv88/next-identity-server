"""What refresh sharing keeps ends at sign-out: the whole chain of refreshes, a refresh still under
way, and the signing-out token itself before its revocation reaches the auth server. Also the
flow cookie an unfinished sign-in left, and the error page's own query."""

from __future__ import annotations

from typing import TYPE_CHECKING

import anyio
import httpx
import pytest

from tests.fake_issuer import APP_URL, Browser, FakeIssuer, form_of, location
from tests.test_sign_in import app, signed_in, start

if TYPE_CHECKING:
    from collections.abc import Callable

    from nextidp.aio import Idp

pytestmark = [pytest.mark.anyio, pytest.mark.usefixtures("issuer")]


async def refreshed(idp: Idp, header: str) -> str | None:
    state = await idp.refresh_if_needed(header)
    return state.cookie_header if state.session is not None else None


async def test_a_sign_out_ends_the_whole_refresh_chain_from_either_end(issuer: FakeIssuer) -> None:
    issuer.token_lifetime = 30  # inside the minute before expiry, so every read refreshes
    for end in (0, 2):
        idp, browser = app(), Browser()
        await signed_in(idp, issuer, browser)
        cookies = [browser.header]
        for _ in range(2):
            following = await refreshed(idp, cookies[-1])
            assert following is not None
            cookies.append(following)
        out = Browser()
        out.cookies = {"__Host-nextidp.session": cookies[end].split("=", 1)[1]}
        before = len(issuer.calls("revoke"))
        await idp.handle(out.post(f"{APP_URL}/auth/logout"))
        assert len(issuer.calls("revoke")) - before == 3
        for cookie in cookies[:2]:
            assert (await idp.refresh_if_needed(cookie)).session is None


async def test_a_refresh_landing_after_the_sign_out_is_refused_and_what_it_brought_revoked(
    issuer: FakeIssuer,
) -> None:
    issuer.token_lifetime = 30
    idp, browser = app(), Browser()
    await signed_in(idp, issuer, browser)
    old = browser.header
    land = anyio.Event()
    answer: Callable[[httpx.Request], httpx.Response] = issuer.routes["token"].side_effect  # type: ignore[assignment]

    async def after_the_sign_out(request: httpx.Request) -> httpx.Response:
        response = answer(request)
        if form_of(request).get("grant_type") == "refresh_token":
            await land.wait()
        return response

    issuer.routes["token"].side_effect = after_the_sign_out
    results: list[object] = []

    async def read() -> None:
        results.append((await idp.refresh_if_needed(old)).session)

    async with anyio.create_task_group() as tasks:
        tasks.start_soon(read)
        await anyio.sleep(0.05)
        await idp.handle(browser.post(f"{APP_URL}/auth/logout"))
        land.set()
    assert results == [None]
    assert len(issuer.calls("revoke")) == 2
    assert (await idp.refresh_if_needed(old)).session is None


async def test_an_old_cookie_is_refused_before_the_revocation_reaches_the_auth_server(
    issuer: FakeIssuer,
) -> None:
    issuer.token_lifetime = 30
    idp, browser = app(), Browser()
    await signed_in(idp, issuer, browser)
    old = browser.header
    issuer.routes["revoke"].side_effect = lambda _request: httpx.Response(503)
    await idp.handle(browser.post(f"{APP_URL}/auth/logout"))
    assert (await idp.refresh_if_needed(old)).session is None


async def test_a_sign_in_replaces_the_flow_cookie_an_unfinished_one_left(
    issuer: FakeIssuer,
) -> None:
    idp, browser = app(), Browser()
    await start(idp, browser)
    long = "/search?q=" + "a" * 4000
    callback = await signed_in(idp, issuer, browser, long)
    assert location(callback) == f"{APP_URL}{long}"


@pytest.mark.parametrize(
    ("error_path", "expected"),
    [
        ("/oops?lang=nl#top", f"{APP_URL}/oops?lang=nl&error=expired#top"),
        ("/oops?error=earlier", f"{APP_URL}/oops?error=expired"),
        ("/", f"{APP_URL}/?error=expired"),
    ],
)
async def test_the_error_lands_in_the_error_paths_own_query(error_path: str, expected: str) -> None:
    idp, browser = app(error_path=error_path), Browser()
    response = await idp.handle(browser.get(f"{APP_URL}/auth/callback?state=x&code=y"))
    assert location(response) == expected
