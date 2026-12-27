from __future__ import annotations

import json
from pathlib import Path
from typing import TYPE_CHECKING
from urllib.parse import parse_qs, urlencode, urlsplit

import anyio
import pytest

from nextidp import WebRequest
from nextidp.aio import Idp, MemoryStore, RedisStore
from tests.fake_issuer import (
    APP_URL,
    CLIENT_ID,
    ISSUER,
    SECRET,
    Browser,
    FakeIssuer,
    form_of,
    location,
)

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable

    import httpx

    from nextidp._web import WebResponse
    from tests.conftest import Clock

pytestmark = [pytest.mark.anyio, pytest.mark.usefixtures("issuer")]

VECTORS = json.loads(Path(__file__).with_name("sealed_vectors.json").read_text(encoding="utf-8"))
SESSION = "__Host-nextidp.session"


def app(store: MemoryStore | None, client_id: str = CLIENT_ID) -> Idp:
    return Idp(
        issuer=ISSUER, client_id=client_id, app_url=APP_URL, secret=SECRET, env={}, store=store
    )


async def sign_in(
    idp: Idp, issuer: FakeIssuer, browser: Browser, sid: str = "idp-session-1"
) -> None:
    issuer.extra_claims = {"sid": sid}
    authorize = location(browser.take(await idp.handle(browser.get(f"{APP_URL}/auth/login"))))
    state = parse_qs(urlsplit(authorize).query)["state"][0]
    code = issuer.issue_code(authorize)
    callback = f"{APP_URL}/auth/callback?{urlencode({'code': code, 'state': state})}"
    browser.take(await idp.handle(browser.get(callback)))


async def backchannel(idp: Idp, token: str | None) -> WebResponse:
    body = urlencode({"logout_token": token}).encode() if token else b""
    headers = {"content-type": "application/x-www-form-urlencoded"}
    return await idp.handle(WebRequest("POST", f"{APP_URL}/auth/backchannel-logout", headers, body))


class TestSessionsInAStore:
    async def test_keep_a_sealed_reference_in_the_cookie_and_nothing_readable_in_the_store(
        self, issuer: FakeIssuer
    ) -> None:
        store = MemoryStore()
        idp, browser = app(store), Browser()
        await sign_in(idp, issuer, browser)
        session = await idp.get_session(browser.header)
        assert session is not None
        assert len(browser.cookies[SESSION]) < 400
        [(key, (value, _))] = store._values.items()
        assert key.startswith(f"nextidp:{CLIENT_ID}:session:")
        assert session.access_token not in value
        assert "user-1" not in value

    async def test_end_at_sign_out_even_for_a_copy_of_the_cookie(self, issuer: FakeIssuer) -> None:
        idp, browser = app(MemoryStore()), Browser()
        await sign_in(idp, issuer, browser)
        copy = browser.header
        browser.take(await idp.handle(browser.post(f"{APP_URL}/auth/logout")))
        assert await idp.get_session(copy) is None

    async def test_are_replaced_by_a_new_sign_in_in_the_same_browser(
        self, issuer: FakeIssuer
    ) -> None:
        store = MemoryStore()
        idp, browser = app(store), Browser()
        await sign_in(idp, issuer, browser)
        await sign_in(idp, issuer, browser)
        assert len(store._values) == 1

    async def test_refresh_in_the_store_keeping_the_same_reference(
        self, issuer: FakeIssuer, clock: Clock
    ) -> None:
        store = MemoryStore()
        idp, browser = app(store), Browser()
        await sign_in(idp, issuer, browser)
        keys = set(store._values)
        clock.advance(560)
        refreshed = await idp.refresh_if_needed(browser.header)
        assert refreshed.session is not None
        assert set(store._values) == keys

    async def test_stay_signed_in_when_another_instance_refreshed_first(
        self, issuer: FakeIssuer, clock: Clock
    ) -> None:
        store = RacingStore()
        first, second, browser = app(store), app(store), Browser()
        await sign_in(first, issuer, browser)
        clock.advance(560)
        header = browser.header

        async def other_instance_refreshes() -> None:
            await first.refresh_if_needed(header)

        store.before_next_read = other_instance_refreshes
        refreshed = await second.refresh_if_needed(header)
        assert refreshed.session is not None
        assert await second.get_session(header) is not None

    async def test_arent_read_back_after_sign_out_even_if_the_record_reappears(
        self, issuer: FakeIssuer
    ) -> None:
        store = MemoryStore()
        idp, browser = app(store), Browser()
        await sign_in(idp, issuer, browser)
        (key,) = [key for key in store._values if ":session:" in key]
        record = await store.get(key)
        assert record is not None
        old = browser.header
        await idp.handle(browser.post(f"{APP_URL}/auth/logout"))
        await store.set(key, record, 600)
        assert await idp.get_session(old) is None

    async def test_arent_written_back_by_a_write_landing_just_after_another_instance_signed_out(
        self, issuer: FakeIssuer, clock: Clock
    ) -> None:
        store = HeldStore()
        first, second, browser = app(store), app(store), Browser()
        await sign_in(first, issuer, browser)
        clock.advance(560)
        store.hold = anyio.Event()
        results: list[object] = []

        async def read() -> None:
            results.append((await first.refresh_if_needed(browser.header)).session)

        async with anyio.create_task_group() as tasks:
            tasks.start_soon(read)
            await anyio.sleep(0.05)
            held, store.hold = store.hold, None
            await second.handle(browser.post(f"{APP_URL}/auth/logout"))
            held.set()
        assert results == [None]
        assert await first.get_session(browser.header) is None

    async def test_arent_written_back_by_a_refresh_landing_after_another_instance_signed_out(
        self, issuer: FakeIssuer, clock: Clock
    ) -> None:
        store = MemoryStore()
        first, second, browser = app(store), app(store), Browser()
        await sign_in(first, issuer, browser)
        clock.advance(560)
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
            results.append((await first.refresh_if_needed(browser.header)).session)

        async with anyio.create_task_group() as tasks:
            tasks.start_soon(read)
            await anyio.sleep(0.05)
            await second.handle(browser.post(f"{APP_URL}/auth/logout"))
            land.set()
        assert results == [None]
        assert await first.get_session(browser.header) is None

    async def test_read_a_session_the_npm_package_wrote(self) -> None:
        reference, record = VECTORS["vectors"][2], VECTORS["vectors"][3]
        store = MemoryStore()
        await store.set(f"nextidp:{CLIENT_ID}:session:abc", record["sealed"], 600)
        idp = Idp(
            issuer=ISSUER,
            client_id=CLIENT_ID,
            app_url=APP_URL,
            secret=VECTORS["secret"],
            env={},
            store=store,
        )
        session = await idp.get_session(f"{SESSION}={reference['sealed']}")
        assert session is not None
        assert session.user.id == "user-1"


class HeldStore(MemoryStore):
    """Holds a session's write until ``hold`` is set."""

    hold: anyio.Event | None = None

    async def set(self, key: str, value: str, ttl_seconds: int) -> None:
        if self.hold is not None and ":session:" in key:
            await self.hold.wait()
        await super().set(key, value, ttl_seconds)


class RacingStore(MemoryStore):
    """Runs ``before_next_read`` once, just before the next read of a session: another
    instance acting between this one's read and its refresh.
    """

    def __init__(self) -> None:
        super().__init__()
        self.before_next_read: Callable[[], Awaitable[None]] | None = None

    async def get(self, key: str) -> str | None:
        value = await super().get(key)
        hook, self.before_next_read = self.before_next_read, None
        if hook is not None and ":session:" in key:
            await hook()
        return value


class TestBackChannelLogout:
    async def test_ends_the_sessions_from_that_auth_server_session_and_no_other(
        self, issuer: FakeIssuer
    ) -> None:
        idp, ended, kept = app(MemoryStore()), Browser(), Browser()
        await sign_in(idp, issuer, ended, sid="s-1")
        await sign_in(idp, issuer, kept, sid="s-2")
        response = await backchannel(idp, issuer.logout_token({"sid": "s-1"}))
        assert response.status == 200
        assert await idp.get_session(ended.header) is None
        assert await idp.get_session(kept.header) is not None

    async def test_ends_a_session_whose_refreshed_id_token_left_out_its_sid(
        self, issuer: FakeIssuer, clock: Clock
    ) -> None:
        idp, browser = app(MemoryStore()), Browser()
        await sign_in(idp, issuer, browser, sid="s-1")
        issuer.extra_claims = {}
        issuer.refresh_id_token_sub = "user-1"
        clock.advance(560)
        assert (await idp.refresh_if_needed(browser.header)).session is not None
        assert (await backchannel(idp, issuer.logout_token({"sid": "s-1"}))).status == 200
        assert await idp.get_session(browser.header) is None

    async def test_without_a_sid_ends_every_session_of_the_person_begun_before(
        self, issuer: FakeIssuer, clock: Clock
    ) -> None:
        idp, before, after = app(MemoryStore()), Browser(), Browser()
        await sign_in(idp, issuer, before)
        clock.advance(5)
        assert (await backchannel(idp, issuer.logout_token({"sid": None}))).status == 200
        clock.advance(5)
        await sign_in(idp, issuer, after)
        assert await idp.get_session(before.header) is None
        assert await idp.get_session(after.header) is not None

    async def test_accepts_a_logout_token_without_a_typ(self, issuer: FakeIssuer) -> None:
        idp, browser = app(MemoryStore()), Browser()
        await sign_in(idp, issuer, browser)
        assert (await backchannel(idp, issuer.logout_token(typ=None))).status == 200
        assert await idp.get_session(browser.header) is None

    @pytest.mark.parametrize(
        "token",
        [
            lambda _: None,
            lambda issuer: issuer.logout_token(forge=True),
            lambda issuer: issuer.logout_token({"nonce": "n"}),
            lambda issuer: issuer.logout_token({"aud": "another-client"}),
            lambda issuer: issuer.logout_token({"events": None}),
            lambda issuer: issuer.logout_token({"sid": None, "sub": None}),
            lambda issuer: issuer.logout_token(typ="JWT"),
            lambda issuer: issuer.id_token({"sub": "user-1"}),
        ],
    )
    async def test_answers_400_to_anything_but_a_logout_token(
        self, issuer: FakeIssuer, token: Callable[[FakeIssuer], str | None]
    ) -> None:
        idp, browser = app(MemoryStore()), Browser()
        await sign_in(idp, issuer, browser)
        assert (await backchannel(idp, token(issuer))).status == 400
        assert await idp.get_session(browser.header) is not None

    async def test_answers_405_to_a_get_and_isnt_there_without_a_store(self) -> None:
        get = await app(MemoryStore()).handle(Browser().get(f"{APP_URL}/auth/backchannel-logout"))
        assert get.status == 405
        assert (await backchannel(app(None), "x")).status == 404

    async def test_keeps_apps_that_share_a_store_apart(self, issuer: FakeIssuer) -> None:
        store = MemoryStore()
        mine, theirs = app(store), app(store, client_id="other-client")
        browser = Browser()
        await sign_in(mine, issuer, browser)
        assert await theirs.get_session(browser.header) is None
        other = issuer.logout_token({"aud": "other-client"})
        assert (await backchannel(theirs, other)).status == 200
        assert await mine.get_session(browser.header) is not None


class FakeRedis:
    def __init__(self) -> None:
        self.values: dict[str, bytes] = {}
        self.expiries: dict[str, int] = {}

    async def get(self, name: str) -> bytes | None:
        return self.values.get(name)

    async def set(self, name: str, value: str, *, ex: int) -> bool:
        self.values[name] = value.encode()
        self.expiries[name] = ex
        return True

    async def delete(self, *names: str) -> int:
        return sum(self.values.pop(name, None) is not None for name in names)


async def test_redis_store_keeps_text_with_an_expiry() -> None:
    redis = FakeRedis()
    store = RedisStore(redis)
    await store.set("k", "v", 60)
    assert await store.get("k") == "v"
    assert redis.expiries["k"] == 60
    await store.delete("k")
    assert await store.get("k") is None
