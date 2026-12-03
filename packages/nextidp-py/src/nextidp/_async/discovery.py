from __future__ import annotations

from nextidp import _clock
from nextidp._async.http import Http, RequestFailedError
from nextidp._compat_async import Lock
from nextidp._protocol import Discovery, parse_discovery
from nextidp.errors import IdpError

_KEEP_SECONDS = 3600


class DiscoveryCache:
    """The issuer's discovery document, fetched once an hour. A failure isn't kept."""

    def __init__(self, http: Http, issuer: str) -> None:
        self._http = http
        self._issuer = issuer
        self._lock = Lock()
        self._value: Discovery | None = None
        self._until = 0.0

    async def get(self) -> Discovery:
        async with self._lock:
            if self._value is not None and self._until > _clock.now():
                return self._value
            try:
                answer = await self._http.get(f"{self._issuer}/.well-known/openid-configuration")
            except RequestFailedError as error:
                raise IdpError("discovery_failed", "The auth server didn't answer.") from error
            if not answer.ok:
                raise IdpError(
                    "discovery_failed",
                    f"Discovery answered {answer.status}.",
                    status=answer.status,
                )
            self._value = parse_discovery(answer.data, self._issuer)
            self._until = _clock.now() + _KEEP_SECONDS
            return self._value
