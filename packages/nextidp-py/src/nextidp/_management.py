"""What the management API answers with, and its refusals: shared by the sync and async clients.

The management API is Next-Identity Server's own (not OpenID Connect): a service looks accounts
up at once, and asks for a sign-out, a disable or an enable, each of which waits for an admin.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Literal, cast

from nextidp._config import misconfigured
from nextidp.errors import IdpError

MANAGEMENT_PATH = "/api/auth/management"
"""Where Next-Identity Server serves the API, after its issuer (with MANAGEMENT_API=true)."""

READ_SCOPE = "management:users.read"
"""Looking accounts up."""
MANAGE_SCOPE = "management:users.manage"
"""Asking for changes, and checking on them."""

ManagedUserStatus = Literal["active", "disabled", "unconfirmed"]
ManagedRequestAction = Literal["user.sign_out", "user.disable", "user.enable"]
ManagedRequestStatus = Literal["pending", "approved", "denied", "expired", "failed"]
"""``pending`` until an admin decides; ``approved`` is done; ``denied`` comes with the admin's
``note``; ``expired`` after 7 days without a decision; ``failed`` when it was approved but
something had changed (``problem`` says what)."""

ManagementRefusal = Literal[
    "invalid_token",
    "insufficient_scope",
    "admin_account",
    "not_found",
    "not_disabled",
    "disabled_by_admin",
    "too_many_pending",
    "invalid_request",
]
"""What the API refuses with:

- ``invalid_token`` (401): the client is disabled, or not linked to the API.
- ``insufficient_scope`` (403): the client lacks the scope the call needs.
- ``admin_account`` (403): only another admin manages an admin's account.
- ``not_found`` (404): no such account. ``find_user`` and ``request`` answer None instead.
- ``not_disabled``, ``disabled_by_admin`` (409): an enable for an account that isn't disabled,
  or that an admin disabled on the admin pages.
- ``too_many_pending`` (429): this service already has 100 requests waiting.
- ``invalid_request`` (400): something in the call was wrong; the message says what.
"""


@dataclass(frozen=True, slots=True)
class ManagedUser:
    """An account as the management API shows it: no secrets, no reason an admin wrote."""

    id: str
    email: str
    name: str
    email_verified: bool
    status: ManagedUserStatus
    disabled_until: datetime | None
    """When a disabled account opens again; None when it's until enabled, or not disabled."""
    two_factor_enabled: bool
    created_at: datetime
    last_active_at: datetime | None


@dataclass(frozen=True, slots=True)
class ManagedRequest:
    """A request this service filed."""

    id: str
    action: ManagedRequestAction
    user_id: str
    status: ManagedRequestStatus
    until: datetime | None
    """For a disable: when the account opens again; None is until enabled."""
    note: str | None
    """What the deciding admin wrote, if anything."""
    problem: str | None
    """Why an approved request couldn't be done, when it failed."""
    created_at: datetime
    expires_at: datetime
    decided_at: datetime | None


@dataclass(frozen=True, slots=True)
class ManagedRequestPage:
    """One page of this service's requests, newest first."""

    requests: tuple[ManagedRequest, ...]
    page: int
    page_count: int
    total: int


class ManagementError(IdpError):
    """A refusal from the management API: ``refusal`` is its code (a ``ManagementRefusal``)."""

    refusal: str

    def __init__(self, refusal: str, message: str, *, status: int) -> None:
        super().__init__("management_refused", message, status=status)
        self.refusal = refusal

    def __repr__(self) -> str:
        return f"ManagementError({self.refusal!r}, {self.message!r})"


def _record(data: object) -> dict[str, object]:
    if not isinstance(data, dict):
        raise IdpError("management_refused", "The management API answered something unreadable.")
    return cast("dict[str, object]", data)


def _moment(value: object) -> datetime | None:
    return datetime.fromisoformat(value) if isinstance(value, str) else None


def _required_moment(value: object) -> datetime:
    moment = _moment(value)
    if moment is None:
        raise IdpError("management_refused", "The management API answered something unreadable.")
    return moment


def _text(value: object) -> str | None:
    return value if isinstance(value, str) else None


def user_of(data: object) -> ManagedUser:
    user = _record(_record(data).get("user"))
    return ManagedUser(
        id=str(user.get("id")),
        email=str(user.get("email")),
        name=str(user.get("name", "")),
        email_verified=user.get("emailVerified") is True,
        status=cast("ManagedUserStatus", user.get("status")),
        disabled_until=_moment(user.get("disabledUntil")),
        two_factor_enabled=user.get("twoFactorEnabled") is True,
        created_at=_required_moment(user.get("createdAt")),
        last_active_at=_moment(user.get("lastActiveAt")),
    )


def _request(record: dict[str, object]) -> ManagedRequest:
    return ManagedRequest(
        id=str(record.get("id")),
        action=cast("ManagedRequestAction", record.get("action")),
        user_id=str(record.get("userId")),
        status=cast("ManagedRequestStatus", record.get("status")),
        until=_moment(record.get("until")),
        note=_text(record.get("note")),
        problem=_text(record.get("problem")),
        created_at=_required_moment(record.get("createdAt")),
        expires_at=_required_moment(record.get("expiresAt")),
        decided_at=_moment(record.get("decidedAt")),
    )


def request_of(data: object) -> ManagedRequest:
    return _request(_record(_record(data).get("request")))


def page_of(data: object) -> ManagedRequestPage:
    body = _record(data)
    listed = body.get("requests")
    return ManagedRequestPage(
        requests=tuple(
            _request(_record(item)) for item in (listed if isinstance(listed, list) else [])
        ),
        page=int(cast("int", body.get("page", 1))),
        page_count=int(cast("int", body.get("pageCount", 1))),
        total=int(cast("int", body.get("total", 0))),
    )


def refusal_of(status: int, data: object) -> ManagementError:
    body = cast("dict[str, object]", data) if isinstance(data, dict) else {}
    code = body.get("error")
    refusal = code if isinstance(code, str) else f"http_{status}"
    description = body.get("error_description")
    said = description if isinstance(description, str) else "No description."
    return ManagementError(
        refusal,
        f"The management API refused the call ({refusal}): {said}",
        status=status,
    )


def iso(value: datetime | str | None) -> str | None:
    """A time as the API takes it (ISO 8601, UTC); a naive datetime is refused, not guessed."""
    if value is None:
        return None
    if isinstance(value, str):
        try:
            value = datetime.fromisoformat(value)
        except ValueError:
            raise misconfigured("a management time must be an ISO 8601 time") from None
    if value.tzinfo is None:
        raise misconfigured("a management time must say its time zone (an aware datetime)")
    return value.astimezone(UTC).isoformat().replace("+00:00", "Z")


def api_url(issuer: str, url: str | None) -> str:
    """The API's address: ``url``, else the issuer's ``/api/auth/management``."""
    address = (url or f"{issuer.rstrip('/')}{MANAGEMENT_PATH}").rstrip("/")
    if not address.startswith(("https://", "http://")):
        raise misconfigured("url must be an http(s) URL")
    return address
