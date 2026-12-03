from __future__ import annotations

import base64
import hashlib
import json
import re
from dataclasses import dataclass, field
from typing import TYPE_CHECKING
from urllib.parse import quote, urlsplit

from nextidp import _clock
from nextidp.errors import IdpError, IdpErrorCode

if TYPE_CHECKING:
    from collections.abc import Mapping

_OAUTH_ERROR = re.compile(r"[A-Za-z0-9_.-]{1,64}")
_RENEW_BEFORE_SECONDS = 60


@dataclass(frozen=True, slots=True, kw_only=True)
class Discovery:
    issuer: str
    authorization_endpoint: str
    token_endpoint: str
    jwks_uri: str
    introspection_endpoint: str | None = None
    revocation_endpoint: str | None = None
    userinfo_endpoint: str | None = None
    end_session_endpoint: str | None = None
    pushed_authorization_request_endpoint: str | None = None
    id_token_signing_alg_values_supported: tuple[str, ...] = ()


def _is_url(value: object) -> bool:
    if not isinstance(value, str):
        return False
    url = urlsplit(value)
    return url.scheme in {"http", "https"} and bool(url.netloc)


def parse_discovery(document: object, expected_issuer: str) -> Discovery:
    """A discovery document whose ``issuer`` is the one it was fetched for (Discovery 4.3)."""
    if not isinstance(document, dict):
        raise IdpError("discovery_failed", "The discovery document isn't a JSON object.")
    required = ("authorization_endpoint", "token_endpoint", "jwks_uri")
    optional = (
        "introspection_endpoint",
        "revocation_endpoint",
        "userinfo_endpoint",
        "end_session_endpoint",
        "pushed_authorization_request_endpoint",
    )
    issuer = document.get("issuer")
    endpoints = {name: document.get(name) for name in (*required, *optional)}
    if not isinstance(issuer, str) or not all(_is_url(endpoints[name]) for name in required):
        raise IdpError("discovery_failed", "The discovery document is missing endpoints.")
    if any(endpoints[name] is not None and not _is_url(endpoints[name]) for name in optional):
        raise IdpError("discovery_failed", "The discovery document has an invalid endpoint.")
    if issuer.rstrip("/") != expected_issuer:
        raise IdpError("discovery_failed", "The discovery document names a different issuer.")
    algorithms = document.get("id_token_signing_alg_values_supported")
    return Discovery(
        issuer=issuer,
        authorization_endpoint=str(endpoints["authorization_endpoint"]),
        token_endpoint=str(endpoints["token_endpoint"]),
        jwks_uri=str(endpoints["jwks_uri"]),
        id_token_signing_alg_values_supported=tuple(
            alg for alg in algorithms if isinstance(alg, str)
        )
        if isinstance(algorithms, list)
        else (),
        **{name: _optional_str(endpoints[name]) for name in optional},
    )


def _optional_str(value: object) -> str | None:
    return value if isinstance(value, str) else None


@dataclass(frozen=True, slots=True, kw_only=True)
class TokenResponse:
    access_token: str
    token_type: str
    expires_in: float | None = None
    scope: str | None = None
    id_token: str | None = None
    refresh_token: str | None = None


def oauth_error(data: object) -> str | None:
    """The OAuth error code in a refusal when it's a plain word; never its description."""
    error = data.get("error") if isinstance(data, dict) else None
    return error if isinstance(error, str) and _OAUTH_ERROR.fullmatch(error) else None


def parse_token_response(data: object, code: IdpErrorCode) -> TokenResponse:
    if isinstance(data, dict):
        access_token = data.get("access_token")
        token_type = data.get("token_type")
        expires_in = data.get("expires_in")
        texts = [data.get(name) for name in ("scope", "id_token", "refresh_token")]
        if (
            isinstance(access_token, str)
            and access_token
            and isinstance(token_type, str)
            and (expires_in is None or _is_number(expires_in))
            and all(text is None or isinstance(text, str) for text in texts)
        ):
            scope, id_token, refresh_token = (_optional_str(text) for text in texts)
            return TokenResponse(
                access_token=access_token,
                token_type=token_type,
                expires_in=expires_in,
                scope=scope,
                id_token=id_token,
                refresh_token=refresh_token,
            )
    raise IdpError(code, "The token endpoint's answer isn't valid.")


def _is_number(value: object) -> bool:
    return isinstance(value, int | float) and not isinstance(value, bool)


def basic_authorization(client_id: str, client_secret: str) -> str:
    """HTTP Basic credentials, each part form-encoded first (RFC 6749 2.3.1)."""
    pair = f"{quote(client_id, safe='')}:{quote(client_secret, safe='')}"
    return "Basic " + base64.b64encode(pair.encode()).decode()


@dataclass(frozen=True, slots=True)
class Client:
    client_id: str
    client_secret: str | None = field(default=None, repr=False)

    def authenticate(self, form: dict[str, str]) -> dict[str, str]:
        """A confidential client's Basic credentials; a public one names itself in the form."""
        if not self.client_secret:
            form["client_id"] = self.client_id
            return {}
        return {"Authorization": basic_authorization(self.client_id, self.client_secret)}


@dataclass(frozen=True, slots=True)
class Issued:
    token: str
    until: float


def issued(tokens: TokenResponse, not_after: float | None = None) -> Issued:
    """The token, kept until a minute (or half a short lifetime) before it expires.

    One with no lifetime isn't kept at all; ``not_after`` caps it for a token that mustn't
    outlive another.
    """
    lifetime = tokens.expires_in or 0
    renew_in = lifetime - min(_RENEW_BEFORE_SECONDS, lifetime / 2)
    until = _clock.now() + max(0, renew_in)
    if not_after is not None:
        until = min(until, not_after - _RENEW_BEFORE_SECONDS)
    return Issued(tokens.access_token, until)


def sha256(value: str) -> str:
    return base64.b64encode(hashlib.sha256(value.encode()).digest()).decode()


def cache_key(*parts: str | None) -> str:
    return json.dumps(parts)


def form_of(fields: Mapping[str, str | None]) -> dict[str, str]:
    return {name: value for name, value in fields.items() if value}
