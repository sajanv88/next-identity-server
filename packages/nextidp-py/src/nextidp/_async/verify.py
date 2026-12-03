from __future__ import annotations

from typing import TYPE_CHECKING

from joserfc import jwt
from joserfc.errors import JoseError
from joserfc.jwt import JWTClaimsRegistry

from nextidp import _clock
from nextidp._access_token import (
    ACCESS_TOKEN_TYPES,
    ALGORITHMS,
    AccessToken,
    invalid,
    jwt_header,
    to_access_token,
)
from nextidp._async.http import Http, RequestFailedError
from nextidp._protocol import Discovery, basic_authorization
from nextidp.errors import IdpError

if TYPE_CHECKING:
    from nextidp._async.keys import KeyCache
    from nextidp._config import ApiConfig

_CLOCK_SKEW_SECONDS = 60


async def verify_jwt_access_token(
    token: str, keys: KeyCache, discovery: Discovery, config: ApiConfig
) -> AccessToken:
    """A JWT access token (RFC 9068): ``typ`` at+jwt, signed by one of the issuer's keys with an
    asymmetric algorithm, ``iss`` the issuer, ``aud`` naming this API, and not expired.
    """
    header = jwt_header(token) or {}
    typ = header.get("typ")
    if not isinstance(typ, str) or typ.lower() not in ACCESS_TOKEN_TYPES:
        raise invalid("The token isn't a JWT access token (its typ isn't at+jwt).")
    alg = header.get("alg")
    kid = header.get("kid")
    if not isinstance(alg, str) or alg not in ALGORITHMS:
        raise invalid("The access token isn't signed with an algorithm the issuer uses.")
    key = await keys.key(discovery.jwks_uri, kid if isinstance(kid, str) else None, alg)
    failure = (
        "The access token didn't verify: expired, for another API, or not signed by the issuer."
    )
    if key is None:
        raise invalid(failure)
    try:
        decoded = jwt.decode(token, key, algorithms=[alg])
        JWTClaimsRegistry(
            now=lambda: int(_clock.now()),
            leeway=_CLOCK_SKEW_SECONDS,
            iss={"essential": True, "value": config.issuer},
            exp={"essential": True},
        ).validate(decoded.claims)
    except JoseError as error:
        raise invalid(failure) from error
    checked = to_access_token(decoded.claims, token)
    if config.audience not in checked.audience:
        raise invalid(failure)
    return checked


async def introspect(
    http: Http, discovery: Discovery, config: ApiConfig, token: str
) -> AccessToken:
    """Ask the auth server whether an opaque token is active (RFC 7662), with this API's
    credentials. It answers only for tokens this client was issued, or for an API it's linked to.
    """
    if discovery.introspection_endpoint is None:
        raise invalid("The auth server has no introspection endpoint, and the token isn't a JWT.")
    if not config.client_id or not config.client_secret:
        raise invalid(
            "An opaque access token can only be checked by introspection, which needs client_id "
            "and client_secret. Ask for tokens with `resource` to get JWTs instead."
        )
    try:
        answer = await http.post_form(
            discovery.introspection_endpoint,
            {"token": token, "token_type_hint": "access_token"},
            {"Authorization": basic_authorization(config.client_id, config.client_secret)},
        )
    except RequestFailedError as error:
        raise IdpError("discovery_failed", "The introspection endpoint didn't answer.") from error
    if not answer.ok:
        raise IdpError(
            "misconfigured",
            f"Introspection answered {answer.status}: check client_id and client_secret.",
            status=answer.status,
        )
    data = answer.data
    if not isinstance(data, dict) or not isinstance(data.get("active"), bool):
        raise invalid("The introspection answer isn't valid.")
    if not data["active"]:
        raise invalid("The access token isn't active.")
    issuer = data.get("iss")
    if issuer is not None and (not isinstance(issuer, str) or issuer.rstrip("/") != config.issuer):
        raise invalid("The access token is from another issuer.")
    checked = to_access_token(data, token)
    own = config.accept_own_tokens and checked.client_id == config.client_id
    if config.audience not in checked.audience and not own:
        raise invalid("The access token is for another API.")
    if checked.expires_at is not None and checked.expires_at <= _clock.now():
        raise invalid("The access token has expired.")
    return checked
