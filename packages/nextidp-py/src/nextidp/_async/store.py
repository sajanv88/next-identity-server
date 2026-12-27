from __future__ import annotations

from http import HTTPStatus
from typing import TYPE_CHECKING, Protocol
from urllib.parse import quote

from nextidp import _clock
from nextidp._async.backend import Loaded
from nextidp._cookies import clear_cookie, read_cookie, write_cookie
from nextidp._pkce import random_token
from nextidp._session import parse_stored_session
from nextidp.errors import IdpError

if TYPE_CHECKING:
    from collections.abc import Mapping

    from nextidp._sealed import Sealer
    from nextidp._session import StoredSession

_REFERENCE_PURPOSE = "nextidp:session-reference"
_RECORD_PURPOSE = "nextidp:stored-session"
_MAX_MEMORY_ENTRIES = 10_000


class SessionStore(Protocol):
    """Somewhere to keep sessions: Redis, a database table, or ``MemoryStore`` for one process.
    Values are strings nextidp already encrypted. ``set`` must expire the key after
    ``ttl_seconds``; ``get`` answers None for a key that's missing or expired.
    """

    async def get(self, key: str) -> str | None:
        """The value under ``key``, or None."""

    async def set(self, key: str, value: str, ttl_seconds: int) -> None:
        """Keep ``value`` under ``key`` for ``ttl_seconds``."""

    async def delete(self, key: str) -> None:
        """Forget ``key``."""


class MemoryStore:
    """A store in this process's memory, for development, tests and a single instance. Every
    session is lost on a restart, and instances don't share it.
    """

    def __init__(self) -> None:
        self._values: dict[str, tuple[str, float]] = {}

    async def get(self, key: str) -> str | None:
        entry = self._values.get(key)
        if entry is None:
            return None
        if entry[1] > _clock.now():
            return entry[0]
        self._values.pop(key, None)
        return None

    async def set(self, key: str, value: str, ttl_seconds: int) -> None:
        now = _clock.now()
        if len(self._values) >= _MAX_MEMORY_ENTRIES:
            for old, (_, until) in list(self._values.items()):
                if until <= now:
                    self._values.pop(old, None)
        self._values[key] = (value, now + ttl_seconds)

    async def delete(self, key: str) -> None:
        self._values.pop(key, None)


class RedisClient(Protocol):
    """What ``RedisStore`` needs of a redis-py client: ``redis.asyncio.Redis`` for
    ``nextidp.aio.Idp``, ``redis.Redis`` for ``nextidp.Idp``.
    """

    async def get(self, name: str) -> object:
        """The value, as bytes or text."""

    async def set(self, name: str, value: str, *, ex: int) -> object:
        """Set a value that expires."""

    async def delete(self, *names: str) -> object:
        """Delete keys."""


class RedisStore:
    """Sessions in Redis, shared by every instance of the app (and by apps on the npm package
    with the same client ID, whose sessions it reads and writes alike).
    """

    def __init__(self, client: RedisClient) -> None:
        self._client = client

    async def get(self, key: str) -> str | None:
        value = await self._client.get(key)
        if isinstance(value, bytes):
            return value.decode()
        return value if isinstance(value, str) else None

    async def set(self, key: str, value: str, ttl_seconds: int) -> None:
        await self._client.set(key, value, ex=ttl_seconds)

    async def delete(self, key: str) -> None:
        await self._client.delete(key)


def _component(value: str) -> str:
    """Encoded as JavaScript's ``encodeURIComponent``, so keys match the npm package's."""
    return quote(value, safe="-_.!~*'()")


class StoreBackend:
    """Sessions in a store, with only a sealed reference in the cookie. It lets the auth server
    end a session from its side (back-channel logout): a mark for the ended auth-server
    session (``sid``) or person (``sub``), which every read of a session checks.
    """

    def __init__(
        self,
        store: SessionStore,
        sealer: Sealer,
        *,
        cookie: str,
        secure: bool,
        max_age: int,
        client_id: str,
    ) -> None:
        self._store = store
        self._sealer = sealer
        self._cookie = cookie
        self._secure = secure
        self._max_age = max_age
        self._prefix = f"nextidp:{_component(client_id)}"

    def _session_key(self, session_id: str) -> str:
        return f"{self._prefix}:session:{session_id}"

    def _ended_key(self, session_id: str) -> str:
        return f"{self._prefix}:ended-session:{session_id}"

    def _sid_key(self, sid: str) -> str:
        return f"{self._prefix}:ended-sid:{_component(sid)}"

    def _sub_key(self, sub: str) -> str:
        return f"{self._prefix}:ended-sub:{_component(sub)}"

    def _referenced(self, jar: Mapping[str, str]) -> str | None:
        reference = self._sealer.unseal(read_cookie(jar, self._cookie), _REFERENCE_PURPOSE)
        session_id = reference.get("id") if reference else None
        return session_id if isinstance(session_id, str) else None

    async def _save(
        self, jar: Mapping[str, str], session_id: str, stored: StoredSession, created_at: int
    ) -> list[str]:
        record = self._sealer.seal(
            {**stored.payload(), "createdAt": created_at}, _RECORD_PURPOSE, self._max_age
        )
        await self._store.set(self._session_key(session_id), record, self._max_age)
        reference = self._sealer.seal({"id": session_id}, _REFERENCE_PURPOSE, self._max_age)
        return write_cookie(
            jar, self._cookie, reference, secure=self._secure, max_age=self._max_age
        )

    async def _ended(self, stored: StoredSession, created_at: int) -> bool:
        sid = stored.claims.get("sid")
        if isinstance(sid, str) and sid and await self._store.get(self._sid_key(sid)):
            return True
        sub = stored.claims.get("sub")
        if not isinstance(sub, str) or not sub:
            return False
        since = await self._store.get(self._sub_key(sub))
        try:
            return since is not None and float(since) >= created_at
        except ValueError:
            return False

    async def load(self, jar: Mapping[str, str]) -> Loaded | None:
        session_id = self._referenced(jar)
        if session_id is None:
            return None
        sealed = await self._store.get(self._session_key(session_id))
        payload = self._sealer.unseal(sealed, _RECORD_PURPOSE)
        stored = parse_stored_session(payload)
        if stored is None or payload is None:
            return None
        created = payload.get("createdAt")
        created_at = int(created) if isinstance(created, int | float) else 0
        signed_out = await self._store.get(self._ended_key(session_id)) is not None
        if signed_out or await self._ended(stored, created_at):
            await self._store.delete(self._session_key(session_id))
            return None
        return Loaded(stored, session_id, created_at)

    async def create(self, jar: Mapping[str, str], stored: StoredSession) -> list[str]:
        previous = self._referenced(jar)
        if previous is not None:
            await self._store.delete(self._session_key(previous))
        return await self._save(jar, random_token(), stored, int(_clock.now()))

    async def update(
        self, jar: Mapping[str, str], loaded: Loaded, stored: StoredSession
    ) -> list[str]:
        ended = IdpError(
            "refresh_failed",
            "The session ended while it was refreshed.",
            status=HTTPStatus.UNAUTHORIZED,
        )
        if loaded.id is not None and await self._store.get(self._session_key(loaded.id)) is None:
            raise ended
        session_id = loaded.id or random_token()
        created_at = loaded.created_at if loaded.created_at is not None else int(_clock.now())
        written = await self._save(jar, session_id, stored, created_at)
        # remove() marks the id before deleting: either it deletes this write, or the mark is seen.
        if await self._store.get(self._ended_key(session_id)) is not None:
            await self._store.delete(self._session_key(session_id))
            raise ended
        return written

    async def remove(self, jar: Mapping[str, str]) -> list[str]:
        session_id = self._referenced(jar)
        if session_id is not None:
            await self._store.set(self._ended_key(session_id), "1", self._max_age)
            await self._store.delete(self._session_key(session_id))
        return clear_cookie(jar, self._cookie, secure=self._secure)

    async def end_idp_session(self, *, sid: str | None, sub: str | None) -> None:
        """A ``sid`` ends this app's sessions from that auth-server session; only without one
        does ``sub`` end every session of the person (OIDC Back-Channel Logout 1.0, 2.4).
        """
        if sid:
            await self._store.set(self._sid_key(sid), "1", self._max_age)
        elif sub:
            await self._store.set(self._sub_key(sub), str(int(_clock.now())), self._max_age)
