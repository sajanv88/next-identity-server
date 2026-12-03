"""The one exception nextidp raises, and its codes."""

from __future__ import annotations

from typing import TYPE_CHECKING, Literal

if TYPE_CHECKING:
    from collections.abc import Sequence

__all__ = ["TOKEN_ERROR_CODES", "IdpError", "IdpErrorCode"]

IdpErrorCode = Literal[
    "misconfigured",
    "discovery_failed",
    "missing_token",
    "invalid_token",
    "insufficient_scope",
    "service_token_failed",
    "token_exchange_failed",
]
"""Why something failed.

- ``misconfigured``: a setting is missing or wrong; the message names it.
- ``discovery_failed``: the auth server's discovery document, keys or introspection endpoint
  couldn't be reached, or answered something invalid.
- ``missing_token``: an API was called without an access token (401).
- ``invalid_token``: the access token is expired, revoked, for another API, or not valid (401).
- ``insufficient_scope``: the access token lacks a scope the route needs (403).
- ``service_token_failed``: the token endpoint refused this service's client credentials.
- ``token_exchange_failed``: the token endpoint refused a token exchange (RFC 8693).
"""

TOKEN_ERROR_CODES: frozenset[IdpErrorCode] = frozenset(
    {"missing_token", "invalid_token", "insufficient_scope"}
)


class IdpError(Exception):
    """Every error nextidp raises. Its message never holds a token, a secret or a claim."""

    code: IdpErrorCode
    status: int | None
    """The status the auth server answered with or, for a token error, the one to answer with."""
    scopes: tuple[str, ...]
    """For a token error: the scopes the route needs, named in the challenge."""
    resource_metadata: str | None
    """For a token error: this API's protected resource metadata URL (RFC 9728)."""

    def __init__(
        self,
        code: IdpErrorCode,
        message: str,
        *,
        status: int | None = None,
        scopes: Sequence[str] = (),
        resource_metadata: str | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.status = status
        self.scopes = tuple(scopes)
        self.resource_metadata = resource_metadata

    @property
    def message(self) -> str:
        return str(self.args[0])

    @property
    def is_token_error(self) -> bool:
        """Whether this is a refusal to answer an API's caller with (401 or 403)."""
        return self.code in TOKEN_ERROR_CODES

    def __repr__(self) -> str:
        return f"IdpError({self.code!r}, {self.message!r})"
