from __future__ import annotations

from dataclasses import dataclass

from joserfc import jwk
from joserfc.errors import JoseError

from nextidp import _clock
from nextidp._async.http import Http, RequestFailedError
from nextidp._compat_async import Lock
from nextidp.errors import IdpError

_MAX_AGE_SECONDS = 600
_COOLDOWN_SECONDS = 60
_KEY_TYPES = {"RS256": "RSA", "PS256": "RSA", "ES256": "EC", "Ed25519": "OKP"}


@dataclass(frozen=True, slots=True)
class _KeySet:
    keys: tuple[tuple[str | None, jwk.Key], ...]
    fetched: float


class KeyCache:
    """The issuer's signing keys: kept ten minutes, and fetched again for an unknown ``kid``,
    at most once a minute.
    """

    def __init__(self, http: Http) -> None:
        self._http = http
        self._lock = Lock()
        self._sets: dict[str, _KeySet] = {}

    async def key(self, jwks_uri: str, kid: str | None, alg: str) -> jwk.Key | None:
        async with self._lock:
            now = _clock.now()
            known = self._sets.get(jwks_uri)
            if known is None or known.fetched + _MAX_AGE_SECONDS <= now:
                known = await self._fetch(jwks_uri)
            found = _find(known, kid, alg)
            if found is None and known.fetched + _COOLDOWN_SECONDS <= now:
                found = _find(await self._fetch(jwks_uri), kid, alg)
            return found

    async def _fetch(self, jwks_uri: str) -> _KeySet:
        try:
            answer = await self._http.get(jwks_uri)
        except RequestFailedError as error:
            raise IdpError("discovery_failed", "The issuer's keys couldn't be fetched.") from error
        listed = answer.data.get("keys") if isinstance(answer.data, dict) else None
        if not answer.ok or not isinstance(listed, list):
            raise IdpError("discovery_failed", "The issuer's keys couldn't be fetched.")
        keys: list[tuple[str | None, jwk.Key]] = []
        for entry in listed:
            if not isinstance(entry, dict) or entry.get("use", "sig") != "sig":
                continue
            try:
                key = jwk.import_key(entry)
            except (JoseError, ValueError, TypeError):
                continue
            kid = entry.get("kid")
            keys.append((kid if isinstance(kid, str) else None, key))
        fetched = _KeySet(tuple(keys), _clock.now())
        self._sets[jwks_uri] = fetched
        return fetched


def _find(keys: _KeySet, kid: str | None, alg: str) -> jwk.Key | None:
    kind = _KEY_TYPES.get(alg)
    candidates = [
        key
        for key_id, key in keys.keys
        if key.key_type == kind and (kid is None or key_id == kid) and key.get("alg", alg) == alg
    ]
    return candidates[0] if len(candidates) == 1 else None
