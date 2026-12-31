"""Receiving Next-Identity Server's webhooks: each is a Security Event Token (RFC 8417) pushed
as RFC 8935 says, signed with the issuer's keys and addressed to this service's client ID.
Refusals answer with RFC 8935's error codes.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from http import HTTPStatus
from typing import Literal

from nextidp.errors import IdpError

SECURITY_EVENT_CONTENT_TYPE = "application/secevent+jwt"
DEFAULT_WEBHOOK_MAX_AGE = 300
"""How old a webhook's token may be, in seconds: each retry is signed again."""
MAX_WEBHOOK_BYTES = 64 * 1024

WebhookErrorCode = Literal[
    "invalid_request",
    "invalid_key",
    "invalid_issuer",
    "invalid_audience",
    "authentication_failed",
]
"""RFC 8935 2.3's error codes, which a refusal answers with as ``err``."""

_RISC = "https://schemas.openid.net/secevent/risc/event-type"
_CAEP = "https://schemas.openid.net/secevent/caep/event-type"
_STANDARD = {
    f"{_RISC}/account-disabled": "user.disabled",
    f"{_RISC}/account-enabled": "user.enabled",
    f"{_RISC}/account-purged": "user.deleted",
    f"{_CAEP}/session-revoked": "user.signed_out_everywhere",
    f"{_CAEP}/credential-change": "user.credential_changed",
    "https://schemas.openid.net/secevent/ssf/event-type/verification": "verification",
}


@dataclass(frozen=True, slots=True)
class WebhookEvent:
    """A webhook that checked out."""

    type: str
    """Its name, such as ``user.created`` or ``verification``; the URI for an unknown one."""
    uri: str
    """The event's URI in the token, as Shared Signals names it where it has one."""
    payload: dict[str, object]
    """What happened: ids and fixed words, and the person's email and name when asked for."""
    jti: str
    """The event's id, the same on every retry: keep it a day to drop a repeat."""
    issued_at: int
    txn: str | None = None
    claims: dict[str, object] = field(default_factory=dict, repr=False)


@dataclass(frozen=True, slots=True)
class WebhookConfig:
    """The issuer, and the service's client ID webhooks are addressed to."""

    issuer: str
    client_id: str


def refused(err: WebhookErrorCode, message: str) -> IdpError:
    return IdpError("invalid_webhook", message, status=HTTPStatus.BAD_REQUEST, webhook_error=err)


def event_type(uri: str, issuer: str) -> str:
    own = f"{issuer}/events/"
    if uri in _STANDARD:
        return _STANDARD[uri]
    return uri.removeprefix(own) if uri.startswith(own) else uri


def security_event_token(content_type: str | None, body: bytes) -> str:
    """The token a webhook carries: RFC 8935's content type, and a small body."""
    kind = (content_type or "").split(";", 1)[0].strip().lower()
    if kind != SECURITY_EVENT_CONTENT_TYPE:
        message = f"The content type isn't {SECURITY_EVENT_CONTENT_TYPE}."
        raise refused("invalid_request", message)
    if len(body) > MAX_WEBHOOK_BYTES:
        raise refused("invalid_request", "The body is too large.")
    try:
        return body.decode().strip()
    except UnicodeDecodeError as error:
        raise refused("invalid_request", "The body isn't a JWT.") from error


@dataclass(frozen=True, slots=True)
class WebhookAnswer:
    status: int
    headers: tuple[tuple[str, str], ...]
    body: bytes


def webhook_error_answer(error: IdpError) -> WebhookAnswer:
    """RFC 8935's 400 with ``err`` for a refusal, which the server doesn't send again (but for
    ``invalid_key``); 503 when the issuer's keys couldn't be fetched, and 500 for anything
    else, which it sends again.
    """
    if error.code == "invalid_webhook" and error.webhook_error is not None:
        body = json.dumps({"err": error.webhook_error, "description": error.message})
        return WebhookAnswer(
            HTTPStatus.BAD_REQUEST,
            (("Content-Type", "application/json"), ("Cache-Control", "no-store")),
            body.encode(),
        )
    status = (
        HTTPStatus.SERVICE_UNAVAILABLE
        if error.code == "discovery_failed"
        else HTTPStatus.INTERNAL_SERVER_ERROR
    )
    return WebhookAnswer(status, (("Cache-Control", "no-store"),), b"")
