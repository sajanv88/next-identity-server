"""What the management API answers with, and its refusals: shared by the sync and async clients.

The management API is Next-Identity Server's own (not OpenID Connect): a service looks accounts
up at once, and asks for a sign-out, a disable or an enable, each of which waits for an admin.
Its organization API is for the platform's own client: organizations, their domains, the
accounts they manage (which act at once), their directory sync tokens and directory groups.
"""

from __future__ import annotations

from dataclasses import dataclass, field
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
ORGANIZATIONS_MANAGE_SCOPE = "organizations:manage"
"""The organization API: changing organizations and their domains."""
ORGANIZATIONS_ACCOUNTS_SCOPE = "organizations:accounts"
"""The organization API: acting on the accounts an organization manages, and reading the groups
its directory pushed."""
ORGANIZATIONS_DIRECTORY_SCOPE = "organizations:directory"
"""The organization API: an organization's directory sync token (with SCIM=true there)."""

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
    "not_the_platform",
    "exists",
    "domain_taken",
    "disabled_elsewhere",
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
- ``not_the_platform`` (403): the organization API, from a client that isn't the platform's,
  or before an admin chose one.
- ``exists``, ``domain_taken`` (409): an organization with this id exists, or another one
  claims one of these domains.
- ``disabled_elsewhere`` (409): an enable for a disable this organization didn't make.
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


@dataclass(frozen=True, slots=True)
class OrganizationDomain:
    """One of an organization's email domains, and the DNS TXT record that proves it."""

    domain: str
    verified: bool
    record_name: str
    """The host to publish the record at."""
    record_value: str
    """The record's text."""


@dataclass(frozen=True, slots=True)
class Organization:
    """An organization as the organization API shows it, under the platform's own id."""

    id: str
    name: str
    domains: tuple[OrganizationDomain, ...]
    require_sso: bool
    """Its managed accounts must sign in through its company sign-in, once that's on."""
    require_two_factor: bool
    """Its managed accounts must have two-factor, unless they sign in through its company
    sign-in."""
    created_at: datetime


@dataclass(frozen=True, slots=True)
class SetupLink:
    """A single-use link for the organization's own admin to set up its company sign-in."""

    url: str
    expires_at: datetime


@dataclass(frozen=True, slots=True)
class DomainCheck:
    """What checking an organization's DNS records found."""

    organization: Organization
    missing: tuple[str, ...]
    """The domains whose record wasn't there (yet)."""


@dataclass(frozen=True, slots=True)
class OrganizationAccountPage:
    """One page of the accounts an organization manages, by email, 50 a page."""

    accounts: tuple[ManagedUser, ...]
    page: int
    page_count: int
    total: int


@dataclass(frozen=True, slots=True)
class DirectoryTokenInfo:
    """The directory sync token in force, never the token itself."""

    created_at: datetime
    expires_at: datetime
    last_used_at: datetime | None


@dataclass(frozen=True, slots=True)
class DirectorySync:
    """An organization's directory sync: where its identity provider sends, and its token."""

    url: str
    """The SCIM base URL to give the identity provider (Okta, Entra ID)."""
    token: DirectoryTokenInfo | None
    """The token in force; None when there's none."""


@dataclass(frozen=True, slots=True)
class DirectoryToken:
    """A new directory sync token, shown once: give it to the identity provider."""

    url: str
    token: str = field(repr=False)
    """Never in ``repr``, so a log line or a traceback can't show it."""
    expires_at: datetime


@dataclass(frozen=True, slots=True)
class DirectoryGroup:
    """A group an organization's directory pushed over SCIM, to map to the platform's roles."""

    id: str
    name: str
    external_id: str | None
    """The identity provider's own id for it, when it sent one."""
    members: int
    """How many members the directory pushed; the members listed are the managed ones only."""
    created_at: datetime
    updated_at: datetime


@dataclass(frozen=True, slots=True)
class DirectoryGroupPage:
    """One page of an organization's directory groups, by name, 50 a page."""

    groups: tuple[DirectoryGroup, ...]
    page: int
    page_count: int
    total: int


@dataclass(frozen=True, slots=True)
class DirectoryGroupMembers:
    """A directory group and one page of its members, as the account list shows accounts."""

    group: DirectoryGroup
    accounts: tuple[ManagedUser, ...]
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


def user_of(data: object, key: str = "user") -> ManagedUser:
    return _user(_record(_record(data).get(key)))


def _user(user: dict[str, object]) -> ManagedUser:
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


def _organization(record: dict[str, object]) -> Organization:
    listed = record.get("domains")
    domains: list[OrganizationDomain] = []
    for item in listed if isinstance(listed, list) else []:
        domain = _record(item)
        proof = _record(domain.get("record"))
        domains.append(
            OrganizationDomain(
                domain=str(domain.get("domain")),
                verified=domain.get("verified") is True,
                record_name=str(proof.get("name")),
                record_value=str(proof.get("value")),
            )
        )
    return Organization(
        id=str(record.get("id")),
        name=str(record.get("name")),
        domains=tuple(domains),
        require_sso=record.get("requireSso") is True,
        require_two_factor=record.get("requireTwoFactor") is True,
        created_at=_required_moment(record.get("createdAt")),
    )


def setup_link_of(data: object) -> SetupLink:
    record = _record(data)
    return SetupLink(
        url=str(record.get("url")), expires_at=_required_moment(record.get("expiresAt"))
    )


def organization_of(data: object) -> Organization:
    return _organization(_record(_record(data).get("organization")))


def domain_check_of(data: object) -> DomainCheck:
    body = _record(data)
    missing = body.get("missing")
    return DomainCheck(
        organization=organization_of(body),
        missing=tuple(str(item) for item in (missing if isinstance(missing, list) else [])),
    )


def account_page_of(data: object) -> OrganizationAccountPage:
    body = _record(data)
    listed = body.get("accounts")
    return OrganizationAccountPage(
        accounts=tuple(
            _user(_record(item)) for item in (listed if isinstance(listed, list) else [])
        ),
        page=int(cast("int", body.get("page", 1))),
        page_count=int(cast("int", body.get("pageCount", 1))),
        total=int(cast("int", body.get("total", 0))),
    )


def directory_sync_of(data: object) -> DirectorySync:
    body = _record(data)
    token = body.get("token")
    info = None
    if isinstance(token, dict):
        record = _record(token)
        info = DirectoryTokenInfo(
            created_at=_required_moment(record.get("createdAt")),
            expires_at=_required_moment(record.get("expiresAt")),
            last_used_at=_moment(record.get("lastUsedAt")),
        )
    return DirectorySync(url=str(body.get("url")), token=info)


def directory_token_of(data: object) -> DirectoryToken:
    body = _record(data)
    return DirectoryToken(
        url=str(body.get("url")),
        token=str(body.get("token")),
        expires_at=_required_moment(body.get("expiresAt")),
    )


def _group(record: dict[str, object]) -> DirectoryGroup:
    members = record.get("members")
    return DirectoryGroup(
        id=str(record.get("id")),
        name=str(record.get("name")),
        external_id=_text(record.get("externalId")),
        members=members if isinstance(members, int) else 0,
        created_at=_required_moment(record.get("createdAt")),
        updated_at=_required_moment(record.get("updatedAt")),
    )


def groups_of(data: object) -> tuple[DirectoryGroup, ...]:
    listed = _record(data).get("groups")
    return tuple(_group(_record(item)) for item in (listed if isinstance(listed, list) else []))


def group_page_of(data: object) -> DirectoryGroupPage:
    body = _record(data)
    return DirectoryGroupPage(
        groups=groups_of(body),
        page=int(cast("int", body.get("page", 1))),
        page_count=int(cast("int", body.get("pageCount", 1))),
        total=int(cast("int", body.get("total", 0))),
    )


def group_members_of(data: object) -> DirectoryGroupMembers:
    body = _record(data)
    page = account_page_of(body)
    return DirectoryGroupMembers(
        group=_group(_record(body.get("group"))),
        accounts=page.accounts,
        page=page.page,
        page_count=page.page_count,
        total=page.total,
    )


_LONGEST_ACTING_USER = 200
_CONTROL = frozenset(map(chr, [*range(0x20), 0x7F]))


def acting_headers(acting_user: str | None) -> dict[str, str]:
    """The X-Acting-User header: who in the platform asked, recorded beside the change."""
    name = (acting_user or "").strip()
    if not name:
        return {}
    if len(name) > _LONGEST_ACTING_USER or any(char in _CONTROL for char in name):
        raise misconfigured("acting_user must be at most 200 characters, without line breaks")
    return {"X-Acting-User": name}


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
