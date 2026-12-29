"""The one exception nextidp raises, and its codes."""

from __future__ import annotations

from typing import TYPE_CHECKING, Literal

if TYPE_CHECKING:
    from collections.abc import Sequence

__all__ = [
    "SIGN_IN_ERROR_CODES",
    "TOKEN_ERROR_CODES",
    "IdpError",
    "IdpErrorCode",
    "SignInErrorCode",
]

SignInErrorCode = Literal[
    "access_denied",
    "expired",
    "state_mismatch",
    "token_failed",
    "invalid_id_token",
    "refresh_failed",
]
"""Why a sign-in didn't finish: the app's ``error_path`` gets ``?error=<code>``, one of these.

- ``access_denied``: the person chose Deny on the auth server.
- ``expired``: the sign-in took over 10 minutes, or its cookie was lost.
- ``state_mismatch``: the answer wasn't for a sign-in this browser started.
- ``token_failed``: the auth server refused the code, or answered with an error.
- ``invalid_id_token``: the ID token's signature, issuer, audience, expiry or nonce was wrong.
- ``refresh_failed``: the refresh token was refused: used, revoked or expired.
"""

SIGN_IN_ERROR_CODES: tuple[SignInErrorCode, ...] = (
    "access_denied",
    "expired",
    "state_mismatch",
    "token_failed",
    "invalid_id_token",
    "refresh_failed",
)

IdpErrorCode = Literal[
    "access_denied",
    "expired",
    "state_mismatch",
    "token_failed",
    "invalid_id_token",
    "refresh_failed",
    "userinfo_failed",
    "pushed_authorization_failed",
    "invalid_logout_token",
    "invalid_webhook",
    "misconfigured",
    "discovery_failed",
    "missing_token",
    "invalid_token",
    "insufficient_scope",
    "service_token_failed",
    "token_exchange_failed",
    "management_refused",
    "management_unavailable",
]
"""Why something failed: a ``SignInErrorCode``, or one of these.

- ``userinfo_failed``: the userinfo endpoint refused the access token or didn't answer.
- ``pushed_authorization_failed``: a sign-in's pushed authorization request (RFC 9126) was
  refused or got no answer, or it's required and the auth server doesn't offer it.
- ``invalid_logout_token``: a back-channel logout token didn't verify.
- ``invalid_webhook``: a webhook wasn't a Security Event Token for this service (400);
  ``webhook_error`` is RFC 8935's code for it.
- ``misconfigured``: a setting is missing or wrong; the message names it.
- ``discovery_failed``: the auth server's discovery document, keys or introspection endpoint
  couldn't be reached, or answered something invalid.
- ``missing_token``: an API was called without an access token (401).
- ``invalid_token``: the access token is expired, revoked, for another API, or not valid (401).
- ``insufficient_scope``: the access token lacks a scope the route needs (403).
- ``service_token_failed``: the token endpoint refused this service's client credentials.
- ``token_exchange_failed``: the token endpoint refused a token exchange (RFC 8693).
- ``management_refused``: the management API refused a call; ``ManagementError.refusal`` says why.
- ``management_unavailable``: the management API didn't answer.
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
    webhook_error: str | None
    """For a refused webhook: RFC 8935's error code, answered as ``err``."""

    def __init__(
        self,
        code: IdpErrorCode,
        message: str,
        *,
        status: int | None = None,
        scopes: Sequence[str] = (),
        resource_metadata: str | None = None,
        webhook_error: str | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.status = status
        self.scopes = tuple(scopes)
        self.resource_metadata = resource_metadata
        self.webhook_error = webhook_error

    @property
    def message(self) -> str:
        return str(self.args[0])

    @property
    def is_token_error(self) -> bool:
        """Whether this is a refusal to answer an API's caller with (401 or 403)."""
        return self.code in TOKEN_ERROR_CODES

    def __repr__(self) -> str:
        return f"IdpError({self.code!r}, {self.message!r})"
