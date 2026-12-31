from __future__ import annotations

from typing import TYPE_CHECKING

from joserfc import jwt
from joserfc.errors import JoseError

from nextidp import _clock
from nextidp._access_token import ALGORITHMS, jwt_header
from nextidp._webhook import DEFAULT_WEBHOOK_MAX_AGE, WebhookEvent, event_type, refused

if TYPE_CHECKING:
    from nextidp._async.keys import KeyCache

_TYPES = frozenset({"secevent+jwt", "application/secevent+jwt"})
_CLOCK_SKEW_SECONDS = 60


async def verify_security_event(
    token: str,
    keys: KeyCache,
    jwks_uri: str,
    *,
    issuer: str,
    client_id: str,
    max_age: int = DEFAULT_WEBHOOK_MAX_AGE,
) -> WebhookEvent:
    """A Security Event Token: signed by one of the issuer's keys, ``typ`` secevent+jwt, ``iss``
    the issuer, ``aud`` this service's client ID, a ``jti``, ``iat`` within ``max_age`` and not
    ahead, and an event in ``events``.
    """
    header = jwt_header(token)
    if header is None:
        raise refused("invalid_request", "The body isn't a JWT.")
    alg = header.get("alg")
    kid = header.get("kid")
    if not isinstance(alg, str) or alg not in ALGORITHMS:
        raise refused("authentication_failed", "It isn't signed with an algorithm the issuer uses.")
    key = await keys.key(jwks_uri, kid if isinstance(kid, str) else None, alg)
    if key is None:
        raise refused("invalid_key", "No key of the issuer's matches the token's.")
    try:
        claims = jwt.decode(token, key, algorithms=[alg]).claims
    except (JoseError, ValueError) as error:
        raise refused("authentication_failed", "Its signature doesn't check out.") from error

    if claims.get("iss") != issuer:
        raise refused("invalid_issuer", "It's from another issuer.")
    audience = claims.get("aud")
    if client_id not in (audience if isinstance(audience, list) else [audience]):
        raise refused("invalid_audience", "It's addressed to another service.")
    typ = header.get("typ")
    if not isinstance(typ, str) or typ.lower() not in _TYPES:
        raise refused(
            "invalid_request", "It isn't a Security Event Token (its typ isn't secevent+jwt)."
        )
    jti = claims.get("jti")
    if not isinstance(jti, str) or not jti:
        raise refused("invalid_request", "It has no jti.")
    issued_at = claims.get("iat")
    if not isinstance(issued_at, int) or isinstance(issued_at, bool):
        raise refused("invalid_request", "It has no iat.")
    now = int(_clock.now())
    if issued_at > now + _CLOCK_SKEW_SECONDS:
        raise refused("invalid_request", "It was signed in the future.")
    if now - issued_at > max_age + _CLOCK_SKEW_SECONDS:
        raise refused("invalid_request", "It was signed too long ago.")

    events = claims.get("events")
    first = next(iter(events.items()), None) if isinstance(events, dict) else None
    if first is None or not isinstance(first[1], dict):
        raise refused("invalid_request", "It carries no event.")
    uri, payload = first
    txn = claims.get("txn")
    return WebhookEvent(
        type=event_type(uri, issuer),
        uri=uri,
        payload=payload,
        jti=jti,
        issued_at=issued_at,
        txn=txn if isinstance(txn, str) else None,
        claims=claims,
    )
