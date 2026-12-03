from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING

from joserfc import jwt
from joserfc.errors import JoseError
from joserfc.jwt import JWTClaimsRegistry

from nextidp import _clock
from nextidp._access_token import jwt_header
from nextidp._async.id_token import signing_algorithms
from nextidp.errors import IdpError

if TYPE_CHECKING:
    from collections.abc import Sequence

    from nextidp._async.keys import KeyCache

_BACKCHANNEL_LOGOUT_EVENT = "http://schemas.openid.net/event/backchannel-logout"
_LOGOUT_TOKEN_TYPES = frozenset({"logout+jwt", "application/logout+jwt"})
_CLOCK_SKEW_SECONDS = 60


@dataclass(frozen=True, slots=True)
class IdpLogout:
    """What the auth server ended: one of its sessions (``sid``), or a person (``sub``)."""

    sid: str | None
    sub: str | None


def _invalid(message: str) -> IdpError:
    return IdpError("invalid_logout_token", message)


async def verify_logout_token(
    token: str,
    keys: KeyCache,
    jwks_uri: str,
    *,
    issuer: str,
    client_id: str,
    algorithms: Sequence[str],
) -> IdpLogout:
    """A logout token (OIDC Back-Channel Logout 1.0, 2.6): signed by one of the issuer's keys,
    ``iss``, ``aud`` this client, ``iat`` and ``exp``, the back-channel logout event, a ``sid``
    or a ``sub``, and no ``nonce``, so an ID token can't pass for one. A ``typ``, when there is
    one, must be logout+jwt.
    """
    header = jwt_header(token) or {}
    alg = header.get("alg")
    kid = header.get("kid")
    typ = header.get("typ")
    if not isinstance(alg, str) or alg not in signing_algorithms(algorithms):
        raise _invalid("The logout token didn't verify.")
    if typ is not None and (not isinstance(typ, str) or typ.lower() not in _LOGOUT_TOKEN_TYPES):
        raise _invalid("The token isn't a logout token (typ).")
    key = await keys.key(jwks_uri, kid if isinstance(kid, str) else None, alg)
    if key is None:
        raise _invalid("The logout token didn't verify.")
    try:
        claims = jwt.decode(token, key, algorithms=[alg]).claims
        JWTClaimsRegistry(
            now=lambda: int(_clock.now()),
            leeway=_CLOCK_SKEW_SECONDS,
            iss={"essential": True, "value": issuer},
            iat={"essential": True},
            exp={"essential": True},
        ).validate(claims)
    except JoseError as error:
        raise _invalid("The logout token didn't verify.") from error
    audience = claims.get("aud")
    if client_id not in (audience if isinstance(audience, list) else [audience]):
        raise _invalid("The logout token didn't verify.")
    events = claims.get("events")
    event = events.get(_BACKCHANNEL_LOGOUT_EVENT) if isinstance(events, dict) else None
    if not isinstance(event, dict):
        raise _invalid("The logout token has no back-channel logout event.")
    if "nonce" in claims:
        raise _invalid("A logout token can't have a nonce.")
    sid = claims.get("sid")
    sub = claims.get("sub")
    sid = sid if isinstance(sid, str) and sid else None
    sub = sub if isinstance(sub, str) and sub else None
    if sid is None and sub is None:
        raise _invalid("The logout token names no session (sid) and no one (sub).")
    return IdpLogout(sid, sub)
