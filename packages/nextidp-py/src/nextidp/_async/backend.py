from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Protocol

from nextidp._cookies import clear_cookie, read_cookie, write_cookie
from nextidp._session import SESSION_PURPOSE, StoredSession, parse_stored_session

if TYPE_CHECKING:
    from collections.abc import Mapping

    from nextidp._sealed import Sealer


@dataclass(frozen=True, slots=True)
class Loaded:
    """A session as read; with a store, its id there and when it began."""

    stored: StoredSession
    id: str | None = None
    created_at: int | None = None


class SessionBackend(Protocol):
    """Where sessions are kept: their own cookie, or a store."""

    async def load(self, jar: Mapping[str, str]) -> Loaded | None:
        """The session the browser's cookies name, or None."""

    async def create(self, jar: Mapping[str, str], stored: StoredSession) -> list[str]:
        """A new session after a sign-in: the Set-Cookie headers that keep it."""

    async def update(
        self, jar: Mapping[str, str], loaded: Loaded, stored: StoredSession
    ) -> list[str]:
        """The same session with new tokens, after a refresh."""

    async def remove(self, jar: Mapping[str, str]) -> list[str]:
        """The Set-Cookie headers that end it."""


class CookieBackend:
    """The session sealed in its own cookie."""

    def __init__(self, sealer: Sealer, *, cookie: str, secure: bool, max_age: int) -> None:
        self._sealer = sealer
        self._cookie = cookie
        self._secure = secure
        self._max_age = max_age

    async def load(self, jar: Mapping[str, str]) -> Loaded | None:
        opened = self._sealer.unseal(read_cookie(jar, self._cookie), SESSION_PURPOSE)
        stored = parse_stored_session(opened)
        return Loaded(stored) if stored is not None else None

    async def create(self, jar: Mapping[str, str], stored: StoredSession) -> list[str]:
        sealed = self._sealer.seal(stored.payload(), SESSION_PURPOSE, self._max_age)
        return write_cookie(jar, self._cookie, sealed, secure=self._secure, max_age=self._max_age)

    async def update(
        self,
        jar: Mapping[str, str],
        loaded: Loaded,  # noqa: ARG002
        stored: StoredSession,
    ) -> list[str]:
        return await self.create(jar, stored)

    async def remove(self, jar: Mapping[str, str]) -> list[str]:
        return clear_cookie(jar, self._cookie, secure=self._secure)
