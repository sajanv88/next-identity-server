from __future__ import annotations

import time
from typing import TYPE_CHECKING

import pytest
import respx

from nextidp import _clock
from nextidp._async import http as async_http
from nextidp._sync import http as sync_http
from tests.fake_issuer import FakeIssuer

if TYPE_CHECKING:
    from collections.abc import Iterator


@pytest.fixture
def anyio_backend() -> str:
    return "asyncio"


@pytest.fixture(autouse=True)
def no_retry_delay(monkeypatch: pytest.MonkeyPatch) -> None:
    async def skip(_: float) -> None:
        return None

    monkeypatch.setattr(async_http, "sleep", skip)
    monkeypatch.setattr(sync_http, "sleep", lambda _: None)


@pytest.fixture
def issuer() -> Iterator[FakeIssuer]:
    with respx.mock(assert_all_called=False) as router:
        yield FakeIssuer(router)


class Clock:
    def __init__(self) -> None:
        self.value = time.time()

    def advance(self, seconds: float) -> None:
        self.value += seconds


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> Clock:
    fake = Clock()
    monkeypatch.setattr(_clock, "now", lambda: fake.value)
    return fake
