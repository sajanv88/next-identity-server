from __future__ import annotations

import hmac
from typing import TYPE_CHECKING

from joserfc import jwt
from joserfc.errors import JoseError
from joserfc.jwt import JWTClaimsRegistry

from nextidp import _clock
from nextidp._access_token import ALGORITHMS, jwt_header
from nextidp.errors import IdpError

if TYPE_CHECKING:
    from collections.abc import Sequence

    from nextidp._async.keys import KeyCache

_CLOCK_SKEW_SECONDS = 30


def signing_algorithms(listed: Sequence[str]) -> tuple[str, ...]:
    """What discovery lists, narrowed to asymmetric algorithms; RS256 when it lists none of them."""
    algorithms = tuple(alg for alg in listed if alg in ALGORITHMS)
    return algorithms or ("RS256",)


def _invalid(message: str) -> IdpError:
    return IdpError("invalid_id_token", message)


async def verify_id_token(
    token: str,
    keys: KeyCache,
    jwks_uri: str,
    *,
    issuer: str,
    client_id: str,
    algorithms: Sequence[str],
    nonce: str | None = None,
) -> dict[str, object]:
    """An ID token (OIDC Core 3.1.3.7): signed by one of the issuer's keys, ``iss`` the issuer,
    ``aud`` this client (and ``azp`` too with several audiences), ``sub``, ``iat``, not expired,
    and the nonce this sign-in sent. A token from a refresh has no nonce to check.
    """
    header = jwt_header(token) or {}
    alg = header.get("alg")
    kid = header.get("kid")
    if not isinstance(alg, str) or alg not in signing_algorithms(algorithms):
        raise _invalid("The ID token isn't signed with an algorithm the issuer uses.")
    key = await keys.key(jwks_uri, kid if isinstance(kid, str) else None, alg)
    if key is None:
        raise _invalid("The ID token didn't verify.")
    try:
        claims = jwt.decode(token, key, algorithms=[alg]).claims
        JWTClaimsRegistry(
            now=lambda: int(_clock.now()),
            leeway=_CLOCK_SKEW_SECONDS,
            iss={"essential": True, "value": issuer},
            sub={"essential": True},
            iat={"essential": True},
            exp={"essential": True},
        ).validate(claims)
    except JoseError as error:
        raise _invalid("The ID token didn't verify.") from error
    audience = claims.get("aud")
    audiences = audience if isinstance(audience, list) else [audience]
    if client_id not in audiences:
        raise _invalid("The ID token didn't verify.")
    azp = claims.get("azp")
    if (len(audiences) > 1 or azp is not None) and azp != client_id:
        raise _invalid("The ID token was issued to another party (azp).")
    if nonce is not None:
        claimed = claims.get("nonce")
        if not isinstance(claimed, str) or not hmac.compare_digest(claimed, nonce):
            raise _invalid("The ID token's nonce isn't the one this sign-in sent.")
    return dict(claims)
