from __future__ import annotations

from dataclasses import dataclass, field
from typing import TYPE_CHECKING

from nextidp import _clock
from nextidp._compat_async import Issue, Lock

if TYPE_CHECKING:
    from nextidp._protocol import Issued


@dataclass(slots=True)
class _Entry:
    lock: Lock = field(default_factory=Lock)
    issued: Issued | None = None


class TokenCache:
    """Tokens asked for once and kept until shortly before they expire, one request at a time
    per key. A refusal is never kept.
    """

    def __init__(self, max_kept: int) -> None:
        self._max_kept = max_kept
        self._guard = Lock()
        self._entries: dict[str, _Entry] = {}

    async def get(self, key: str, issue: Issue, *, fresh: bool = False) -> str:
        entry = await self._entry(key)
        async with entry.lock:
            if not fresh and entry.issued is not None and entry.issued.until > _clock.now():
                return entry.issued.token
            entry.issued = None
            entry.issued = await issue()
            return entry.issued.token

    def drop(self, token: str) -> None:
        """Forget a token, wherever it's kept."""
        for entry in list(self._entries.values()):
            if entry.issued is not None and entry.issued.token == token:
                entry.issued = None

    async def _entry(self, key: str) -> _Entry:
        async with self._guard:
            entry = self._entries.get(key)
            if entry is None:
                if len(self._entries) >= self._max_kept:
                    self._prune()
                entry = self._entries[key] = _Entry()
            return entry

    def _prune(self) -> None:
        now = _clock.now()
        for key, entry in list(self._entries.items()):
            if not entry.lock.locked() and (entry.issued is None or entry.issued.until <= now):
                del self._entries[key]
        if len(self._entries) >= self._max_kept:
            oldest = next(
                (key for key, entry in self._entries.items() if not entry.lock.locked()), None
            )
            if oldest is not None:
                del self._entries[oldest]
