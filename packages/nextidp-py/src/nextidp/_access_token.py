from __future__ import annotations

import base64
import binascii
import json
import re
from dataclasses import dataclass, field
from http import HTTPStatus
from typing import TYPE_CHECKING, NotRequired, TypedDict

from nextidp.errors import IdpError

if TYPE_CHECKING:
    from collections.abc import Mapping, Sequence

    from nextidp._config import ApiConfig

_BEARER = re.compile(r"Bearer +([A-Za-z0-9\-._~+/]+=*)\s*", re.IGNORECASE)
ACCESS_TOKEN_TYPES = frozenset({"at+jwt", "application/at+jwt"})
ALGORITHMS = ("RS256", "PS256", "ES256", "Ed25519")


@dataclass(frozen=True, slots=True, kw_only=True)
class AccessToken:
    """An access token that checked out."""

    subject: str | None
    """``sub``: the person or, for a service calling as itself, its client ID."""
    client_id: str | None
    """The app the token was issued to."""
    is_service: bool
    """A service calling as itself (client credentials), not on a person's behalf."""
    scopes: tuple[str, ...]
    audience: tuple[str, ...]
    expires_at: int | None
    """Seconds since the epoch."""
    claims: Mapping[str, object] = field(repr=False)
    """Every claim, or every field of the introspection answer."""
    raw: str = field(repr=False)
    """The token as the caller sent it, for ``exchange_token``. Never pass it on or log it."""


def invalid(message: str) -> IdpError:
    return IdpError("invalid_token", message, status=HTTPStatus.UNAUTHORIZED)


def bearer_token(authorization: str | None) -> str | None:
    """The token in an ``Authorization: Bearer ...`` header (RFC 6750 2.1), or None."""
    if not authorization:
        return None
    match = _BEARER.fullmatch(authorization)
    return match.group(1) if match else None


def _strings(value: object) -> tuple[str, ...]:
    if isinstance(value, str):
        return tuple(value.split())
    if isinstance(value, list):
        return tuple(item for item in value if isinstance(item, str))
    return ()


def _audience(value: object) -> tuple[str, ...]:
    """``aud`` as RFC 7519 has it: a string is one audience, spaces and all."""
    return (value,) if isinstance(value, str) else _strings(value)


def to_access_token(claims: Mapping[str, object], raw: str) -> AccessToken:
    subject = claims.get("sub")
    subject = subject if isinstance(subject, str) else None
    client_id = next(
        (value for value in (claims.get("client_id"), claims.get("azp")) if isinstance(value, str)),
        None,
    )
    expires_at = claims.get("exp")
    return AccessToken(
        subject=subject,
        client_id=client_id,
        is_service=subject is not None and subject == client_id,
        scopes=_strings(claims.get("scope")),
        audience=_audience(claims.get("aud")),
        expires_at=int(expires_at)
        if isinstance(expires_at, int | float) and not isinstance(expires_at, bool)
        else None,
        claims=claims,
        raw=raw,
    )


def require_scopes(token: AccessToken, required: Sequence[str]) -> None:
    """Raise ``insufficient_scope`` (403) unless every required scope was granted."""
    missing = [scope for scope in required if scope not in token.scopes]
    if missing:
        raise IdpError(
            "insufficient_scope",
            f"The access token lacks: {' '.join(missing)}.",
            status=HTTPStatus.FORBIDDEN,
            scopes=required,
        )


def _decode_part(part: str) -> object:
    padded = part + "=" * (-len(part) % 4)
    try:
        return json.loads(base64.urlsafe_b64decode(padded))
    except (binascii.Error, ValueError):
        return None


def jwt_header(token: str) -> dict[str, object] | None:
    """A JWT's protected header, unchecked, or None when the token isn't a JWT."""
    parts = token.split(".")
    if len(parts) != 3:  # noqa: PLR2004
        return None
    header = _decode_part(parts[0])
    return header if isinstance(header, dict) else None


def jwt_expiry(token: str) -> int | None:
    """When a JWT says it expires, unchecked."""
    parts = token.split(".")
    if len(parts) != 3:  # noqa: PLR2004
        return None
    payload = _decode_part(parts[1])
    exp = payload.get("exp") if isinstance(payload, dict) else None
    return int(exp) if isinstance(exp, int | float) and not isinstance(exp, bool) else None


def _quoted(value: str) -> str:
    return '"' + value.replace("\\", "\\\\").replace('"', '\\"') + '"'


def bearer_challenge(error: IdpError) -> str:
    """The ``WWW-Authenticate`` challenge for a refused request (RFC 6750 3, RFC 9728 5.1)."""
    parts: list[str] = []
    if error.code != "missing_token":
        code = "insufficient_scope" if error.code == "insufficient_scope" else "invalid_token"
        parts += [f"error={_quoted(code)}", f"error_description={_quoted(error.message)}"]
    if error.scopes:
        parts.append(f"scope={_quoted(' '.join(error.scopes))}")
    if error.resource_metadata:
        parts.append(f"resource_metadata={_quoted(error.resource_metadata)}")
    return f"Bearer {', '.join(parts)}" if parts else "Bearer"


@dataclass(frozen=True, slots=True)
class TokenRefusal:
    """The status, headers and JSON body to answer a refused request with."""

    status: int
    headers: Mapping[str, str]
    body: Mapping[str, str]


def token_refusal(error: IdpError) -> TokenRefusal:
    status = HTTPStatus.FORBIDDEN if error.code == "insufficient_scope" else HTTPStatus.UNAUTHORIZED
    return TokenRefusal(
        status=status,
        headers={"WWW-Authenticate": bearer_challenge(error), "Cache-Control": "no-store"},
        body={"error": error.code, "error_description": error.message},
    )


class ResourceMetadataDocument(TypedDict):
    """The protected resource metadata document (RFC 9728 2)."""

    resource: str
    authorization_servers: list[str]
    bearer_methods_supported: list[str]
    scopes_supported: NotRequired[list[str]]
    resource_name: NotRequired[str]


def resource_metadata_document(config: ApiConfig) -> ResourceMetadataDocument | None:
    metadata = config.resource_metadata
    if metadata is None:
        return None
    document: ResourceMetadataDocument = {
        "resource": config.audience,
        "authorization_servers": [config.issuer],
        "bearer_methods_supported": ["header"],
    }
    if metadata.scopes:
        document["scopes_supported"] = list(metadata.scopes)
    if metadata.name:
        document["resource_name"] = metadata.name
    return document


_METADATA_CORS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
    "Access-Control-Allow-Headers": "*",
}


@dataclass(frozen=True, slots=True)
class MetadataAnswer:
    """A framework-neutral answer for the protected resource metadata's path."""

    status: int
    headers: Mapping[str, str]
    body: bytes


def resource_metadata_answer(config: ApiConfig, method: str, path: str) -> MetadataAnswer | None:
    """The answer at the metadata's path, or None for any other path or while it's off."""
    document = resource_metadata_document(config)
    metadata = config.resource_metadata
    if document is None or metadata is None or path.rstrip("/") != metadata.path:
        return None
    if method == "OPTIONS":
        return MetadataAnswer(HTTPStatus.NO_CONTENT, _METADATA_CORS, b"")
    if method not in {"GET", "HEAD"}:
        return MetadataAnswer(HTTPStatus.METHOD_NOT_ALLOWED, {"Allow": "GET, HEAD, OPTIONS"}, b"")
    body = json.dumps(document, separators=(",", ":")).encode()
    headers = {
        "Content-Type": "application/json",
        "Cache-Control": "public, max-age=3600",
        **_METADATA_CORS,
    }
    return MetadataAnswer(HTTPStatus.OK, headers, b"" if method == "HEAD" else body)
