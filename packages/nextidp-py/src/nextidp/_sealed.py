"""Cookies as encrypted JWTs (JWE ``dir`` + A256GCM), with a key per purpose derived by HKDF
from the secret: the same format as the npm package's, so either can open the other's.
"""

from __future__ import annotations

import json
from typing import TYPE_CHECKING

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from joserfc import jwe
from joserfc.errors import JoseError
from joserfc.jwk import OctKey

from nextidp import _clock

if TYPE_CHECKING:
    from collections.abc import Mapping, Sequence

_SALT = b"nextidp sealed cookie"
_HEADER = {"alg": "dir", "enc": "A256GCM"}
_ALGORITHMS = ["dir", "A256GCM"]


def _derive(secret: str, purpose: str) -> OctKey:
    hkdf = HKDF(algorithm=hashes.SHA256(), length=32, salt=_SALT, info=purpose.encode())
    return OctKey.import_key(hkdf.derive(secret.encode()))


class Sealer:
    """Seals with the first secret and opens with any of them, so a secret can be rotated."""

    def __init__(self, secrets: Sequence[str]) -> None:
        self._secrets = tuple(secrets)
        self._keys: dict[tuple[str, str], OctKey] = {}

    def _key(self, secret: str, purpose: str) -> OctKey:
        key = self._keys.get((secret, purpose))
        if key is None:
            key = self._keys[(secret, purpose)] = _derive(secret, purpose)
        return key

    def seal(self, payload: Mapping[str, object], purpose: str, max_age: int) -> str:
        now = int(_clock.now())
        claims = {**payload, "iat": now, "exp": now + max_age}
        plaintext = json.dumps(claims, separators=(",", ":"))
        key = self._key(self._secrets[0], purpose)
        return jwe.encrypt_compact(_HEADER, plaintext, key, algorithms=_ALGORITHMS)

    def unseal(self, value: str | None, purpose: str) -> dict[str, object] | None:
        """The payload, or None if it's missing, altered, sealed for another purpose, expired,
        or sealed with a secret no longer in the list.
        """
        if not value:
            return None
        for secret in self._secrets:
            try:
                opened = jwe.decrypt_compact(
                    value, self._key(secret, purpose), algorithms=_ALGORITHMS
                )
                claims = json.loads(opened.plaintext or b"")
            except (JoseError, ValueError):
                continue
            if not isinstance(claims, dict):
                return None
            exp = claims.get("exp")
            if not isinstance(exp, int | float) or isinstance(exp, bool) or exp <= _clock.now():
                return None
            return claims
        return None
