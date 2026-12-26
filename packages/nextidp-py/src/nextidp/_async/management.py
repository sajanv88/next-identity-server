"""A service's side of Next-Identity Server's management API.

Accounts are looked up at once. A sign-out, a disable or an enable is asked for, and waits for
an admin's approval: the answer is a request to check back on, not something done.
``organizations`` is the organization API, for the platform's own client, whose account
actions act at once. The service's own token (client credentials) is asked for per scope,
kept, and renewed once if the API refuses it.
"""

from __future__ import annotations

from http import HTTPStatus
from typing import TYPE_CHECKING, Unpack
from urllib.parse import quote, urlencode

from nextidp._async.http import Http, RequestFailedError
from nextidp._async.idp import Idp
from nextidp._config import misconfigured
from nextidp._management import (
    MANAGE_SCOPE,
    ORGANIZATIONS_ACCOUNTS_SCOPE,
    ORGANIZATIONS_DIRECTORY_SCOPE,
    ORGANIZATIONS_MANAGE_SCOPE,
    READ_SCOPE,
    DirectoryGroup,
    DirectoryGroupMembers,
    DirectoryGroupPage,
    DirectorySync,
    DirectoryToken,
    DomainCheck,
    ManagedRequest,
    ManagedRequestPage,
    ManagedRequestStatus,
    ManagedUser,
    ManagementError,
    Organization,
    OrganizationAccountPage,
    SetupLink,
    account_page_of,
    acting_headers,
    api_url,
    directory_sync_of,
    directory_token_of,
    domain_check_of,
    group_members_of,
    group_page_of,
    groups_of,
    iso,
    organization_of,
    page_of,
    refusal_of,
    request_of,
    setup_link_of,
    user_of,
)
from nextidp.errors import IdpError

if TYPE_CHECKING:
    from collections.abc import Mapping, Sequence
    from datetime import datetime
    from types import TracebackType
    from typing import Self

    import httpx

    from nextidp._async.http import Answer
    from nextidp._config import IdpOptions


class Management:
    """A client for the management API, for a service with its own confidential client.

    Give it an ``Idp`` with the service's settings, or the settings themselves (``issuer``,
    ``client_id`` and ``client_secret``, else IDP_ISSUER, IDP_CLIENT_ID, IDP_CLIENT_SECRET).
    The client needs the API and its scopes on the auth server's admin screen. Server code
    only: it holds the client secret.
    """

    def __init__(
        self,
        idp: Idp | None = None,
        *,
        url: str | None = None,
        http_client: httpx.AsyncClient | None = None,
        **options: Unpack[IdpOptions],
    ) -> None:
        """``url`` is the API's address, ``<issuer>/api/auth/management`` by default."""
        self._owns_idp = idp is None
        self._idp = idp if idp is not None else Idp(http_client=http_client, **options)
        self._url_option = url
        self._url: str | None = None
        self._http = Http(http_client)
        self.organizations = Organizations(self)
        """The organization API, for the platform's own client."""

    @property
    def url(self) -> str:
        """The management API's address; settings are checked on first use."""
        if self._url is None:
            self._url = api_url(self._idp.service_config.issuer, self._url_option)
        return self._url

    async def _call(
        self,
        scope: str | Sequence[str],
        path: str,
        body: Mapping[str, object] | None = None,
        extra_headers: Mapping[str, str] | None = None,
    ) -> Answer:
        """A GET of ``path``, or a POST of ``body`` to it, with the token for ``scope``.

        A refused token is dropped and the call made once more with a new one.
        """
        url = f"{self.url}{path}"
        scopes = [scope] if isinstance(scope, str) else list(scope)

        async def sent(token: str) -> Answer:
            headers = {"Authorization": f"Bearer {token}", **(extra_headers or {})}
            try:
                if body is None:
                    return await self._http.get(url, headers)
                return await self._http.post_json(url, body, headers)
            except RequestFailedError:
                # The HTTP error isn't chained: it holds the request, and its Authorization.
                pass
            raise IdpError("management_unavailable", "The management API didn't answer.")

        token = await self._idp.service_token(scopes=scopes, resource=self.url)
        answer = await sent(token)
        if answer.status != HTTPStatus.UNAUTHORIZED:
            return answer
        self._idp.drop_service_token(token)
        fresh = await self._idp.service_token(scopes=scopes, resource=self.url, fresh=True)
        return await sent(fresh)

    async def _ask(self, path: str, body: Mapping[str, object]) -> ManagedRequest:
        answer = await self._call(MANAGE_SCOPE, path, body)
        if not answer.ok:
            raise refusal_of(answer.status, answer.data)
        return request_of(answer.data)

    async def find_user(
        self, *, email: str | None = None, user_id: str | None = None
    ) -> ManagedUser | None:
        """An account by ``email`` or ``user_id``, at once; None when there's none (read scope)."""
        if (email is None) == (user_id is None):
            raise TypeError("find_user takes one of email or user_id")
        query = urlencode({"email": email} if email is not None else {"id": user_id})
        answer = await self._call(READ_SCOPE, f"/users?{query}")
        if answer.status == HTTPStatus.NOT_FOUND:
            return None
        if not answer.ok:
            raise refusal_of(answer.status, answer.data)
        return user_of(answer.data)

    async def sign_out(self, user_id: str) -> ManagedRequest:
        """Ask for the account to be signed out everywhere. Waits for an admin: not done yet."""
        return await self._ask("/users/sign-out", {"userId": user_id})

    async def disable(
        self,
        user_id: str,
        *,
        until: datetime | str | None = None,
        reason: str | None = None,
    ) -> ManagedRequest:
        """Ask for the account to be disabled, until ``until`` (within a year) or until enabled.

        ``reason`` is for the admins who decide; the person never sees it. Waits for an admin.
        """
        body: dict[str, object] = {"userId": user_id}
        moment = iso(until)
        if moment is not None:
            body["until"] = moment
        if reason:
            body["reason"] = reason
        return await self._ask("/users/disable", body)

    async def enable(self, user_id: str) -> ManagedRequest:
        """Ask for a disabled account to be enabled. Waits for an admin.

        Refused (``disabled_by_admin``) for an account an admin disabled on the admin pages,
        and (``not_disabled``) for one that isn't disabled.
        """
        return await self._ask("/users/enable", {"userId": user_id})

    async def request(self, request_id: str) -> ManagedRequest | None:
        """One of this service's requests, as it stands now; None when there's none."""
        path = f"/requests/{_segment(request_id)}"
        answer = await self._call(MANAGE_SCOPE, path)
        if answer.status == HTTPStatus.NOT_FOUND:
            return None
        if not answer.ok:
            raise refusal_of(answer.status, answer.data)
        return request_of(answer.data)

    async def requests(
        self,
        *,
        status: ManagedRequestStatus | None = None,
        user_id: str | None = None,
        since: datetime | str | None = None,
        page: int | None = None,
    ) -> ManagedRequestPage:
        """This service's requests, newest first, 50 a page.

        ``since`` keeps those decided or expired since then: what changed since the last check.
        """
        query: dict[str, str] = {}
        if status is not None:
            query["status"] = status
        if user_id is not None:
            query["userId"] = user_id
        moment = iso(since)
        if moment is not None:
            query["since"] = moment
        if page is not None:
            query["page"] = str(page)
        suffix = f"?{urlencode(query)}" if query else ""
        answer = await self._call(MANAGE_SCOPE, f"/requests{suffix}")
        if not answer.ok:
            raise refusal_of(answer.status, answer.data)
        return page_of(answer.data)

    async def aclose(self) -> None:
        """Close the HTTP clients it made itself (not an ``Idp`` it was given)."""
        await self._http.aclose()
        if self._owns_idp:
            await self._idp.aclose()

    async def __aenter__(self) -> Self:
        return self

    async def __aexit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        traceback: TracebackType | None,
    ) -> None:
        await self.aclose()


def _segment(value: str) -> str:
    """An id as one path segment.

    ``.`` and ``..`` survive quoting and would move the call to another path, so they're refused,
    as is an empty id.
    """
    if value in {"", ".", ".."}:
        raise misconfigured('an id must not be empty, "." or ".."')
    return quote(value, safe="")


def _quoted(organization_id: str, rest: str = "") -> str:
    return f"/organizations/{_segment(organization_id)}{rest}"


class Organizations:
    """The organization API, for the client an admin chose as the platform.

    Another client, or any before an admin chooses one, is refused with ``not_the_platform``.
    An organization the platform didn't create reads as none. Account calls act at once, and
    only on accounts the organization manages: an email at one of its verified domains, or
    below one, never an admin's. Changes take ``acting_user``, the platform's user who asked,
    sent as X-Acting-User and recorded; the server trusts it for nothing else.
    """

    def __init__(self, management: Management) -> None:
        self._management = management

    async def _change(
        self,
        scope: str | Sequence[str],
        path: str,
        body: Mapping[str, object],
        acting_user: str | None,
    ) -> object:
        headers = acting_headers(acting_user)
        answer = await self._management._call(scope, path, body, headers)
        if not answer.ok:
            raise refusal_of(answer.status, answer.data)
        return answer.data

    async def _read(self, scope: str, path: str) -> object | None:
        answer = await self._management._call(scope, path)
        if answer.status == HTTPStatus.NOT_FOUND:
            return None
        if not answer.ok:
            raise refusal_of(answer.status, answer.data)
        return answer.data

    async def _account(
        self,
        organization_id: str,
        action: str,
        body: Mapping[str, object],
        acting_user: str | None,
    ) -> ManagedUser:
        path = _quoted(organization_id, f"/accounts/{action}")
        data = await self._change(ORGANIZATIONS_ACCOUNTS_SCOPE, path, body, acting_user)
        return user_of(data, "account")

    async def create(
        self,
        organization_id: str,
        name: str,
        *,
        domains: list[str] | None = None,
        acting_user: str | None = None,
    ) -> Organization:
        """Create one under the platform's own id (a UUID), with the domains it claims."""
        body: dict[str, object] = {"id": organization_id, "name": name}
        if domains is not None:
            body["domains"] = domains
        data = await self._change(ORGANIZATIONS_MANAGE_SCOPE, "/organizations", body, acting_user)
        return organization_of(data)

    async def get(self, organization_id: str) -> Organization | None:
        """One of the platform's organizations; None when there's none."""
        data = await self._read(ORGANIZATIONS_MANAGE_SCOPE, _quoted(organization_id))
        return None if data is None else organization_of(data)

    async def rename(
        self, organization_id: str, name: str, *, acting_user: str | None = None
    ) -> Organization:
        path = _quoted(organization_id, "/rename")
        data = await self._change(ORGANIZATIONS_MANAGE_SCOPE, path, {"name": name}, acting_user)
        return organization_of(data)

    async def set_domains(
        self, organization_id: str, domains: list[str], *, acting_user: str | None = None
    ) -> Organization:
        """Replace its domains; the verified ones it keeps stay verified."""
        path = _quoted(organization_id, "/domains")
        body = {"domains": domains}
        data = await self._change(ORGANIZATIONS_MANAGE_SCOPE, path, body, acting_user)
        return organization_of(data)

    async def verify_domains(
        self, organization_id: str, *, acting_user: str | None = None
    ) -> DomainCheck:
        """Look for each domain's DNS record now."""
        path = _quoted(organization_id, "/verify-domains")
        data = await self._change(ORGANIZATIONS_MANAGE_SCOPE, path, {}, acting_user)
        return domain_check_of(data)

    async def settings(
        self,
        organization_id: str,
        *,
        require_sso: bool | None = None,
        require_two_factor: bool | None = None,
        acting_user: str | None = None,
    ) -> Organization:
        """Change its settings; anything left as None stays."""
        path = _quoted(organization_id, "/settings")
        body: dict[str, object] = {}
        if require_sso is not None:
            body["requireSso"] = require_sso
        if require_two_factor is not None:
            body["requireTwoFactor"] = require_two_factor
        data = await self._change(ORGANIZATIONS_MANAGE_SCOPE, path, body, acting_user)
        return organization_of(data)

    async def setup_link(
        self,
        organization_id: str,
        *,
        acting_user: str | None = None,
        directory_sync: bool = False,
    ) -> SetupLink:
        """A new link, valid for 24 hours. Send it to the organization's admin only.

        With ``directory_sync``, the setup page also offers directory sync: the link is asked
        for with the directory scope too.
        """
        path = _quoted(organization_id, "/setup-link")
        scopes = [ORGANIZATIONS_MANAGE_SCOPE]
        if directory_sync:
            scopes.append(ORGANIZATIONS_DIRECTORY_SCOPE)
        data = await self._change(scopes, path, {}, acting_user)
        return setup_link_of(data)

    async def end_setup_links(self, organization_id: str, *, acting_user: str | None = None) -> int:
        """End every setup link it was given and the setup sessions they started.

        Answers how many were live.
        """
        path = _quoted(organization_id, "/setup-link/end")
        data = await self._change(ORGANIZATIONS_MANAGE_SCOPE, path, {}, acting_user)
        ended = data.get("ended") if isinstance(data, dict) else None
        return ended if isinstance(ended, int) else 0

    async def delete(self, organization_id: str, *, acting_user: str | None = None) -> bool:
        """Delete it, with its company sign-in. False when there was none."""
        path = _quoted(organization_id, "/delete")
        try:
            await self._change(ORGANIZATIONS_MANAGE_SCOPE, path, {}, acting_user)
        except ManagementError as error:
            if error.refusal == "not_found":
                return False
            raise
        return True

    async def accounts(
        self, organization_id: str, *, page: int | None = None
    ) -> OrganizationAccountPage:
        """The accounts it manages, 50 a page."""
        suffix = "" if page is None else f"?{urlencode({'page': str(page)})}"
        path = _quoted(organization_id, f"/accounts{suffix}")
        data = await self._read(ORGANIZATIONS_ACCOUNTS_SCOPE, path)
        if data is None:
            raise ManagementError("not_found", "There's no such organization.", status=404)
        return account_page_of(data)

    async def find_account(
        self, organization_id: str, *, email: str | None = None, user_id: str | None = None
    ) -> ManagedUser | None:
        """One account it manages, by ``email`` or ``user_id``; None when it manages none such."""
        if (email is None) == (user_id is None):
            raise TypeError("find_account takes one of email or user_id")
        query = urlencode({"email": email} if email is not None else {"id": user_id})
        data = await self._read(
            ORGANIZATIONS_ACCOUNTS_SCOPE, _quoted(organization_id, f"/accounts/lookup?{query}")
        )
        return None if data is None else user_of(data, "account")

    async def sign_out(
        self, organization_id: str, user_id: str, *, acting_user: str | None = None
    ) -> ManagedUser:
        """Sign the account out everywhere, at once, and revoke its apps' tokens."""
        return await self._account(organization_id, "sign-out", {"userId": user_id}, acting_user)

    async def disable(
        self,
        organization_id: str,
        user_id: str,
        *,
        until: datetime | str | None = None,
        reason: str | None = None,
        acting_user: str | None = None,
    ) -> ManagedUser:
        """Disable the account at once, until ``until`` (within a year) or until enabled."""
        body: dict[str, object] = {"userId": user_id}
        moment = iso(until)
        if moment is not None:
            body["until"] = moment
        if reason:
            body["reason"] = reason
        return await self._account(organization_id, "disable", body, acting_user)

    async def enable(
        self, organization_id: str, user_id: str, *, acting_user: str | None = None
    ) -> ManagedUser:
        """Enable an account this organization disabled (``disabled_elsewhere`` for another)."""
        return await self._account(organization_id, "enable", {"userId": user_id}, acting_user)

    async def reset_two_factor(
        self, organization_id: str, user_id: str, *, acting_user: str | None = None
    ) -> ManagedUser:
        """Turn the account's two-factor off, so it sets it up again."""
        body = {"userId": user_id}
        return await self._account(organization_id, "reset-two-factor", body, acting_user)

    async def directory(self, organization_id: str) -> DirectorySync | None:
        """Its directory sync: the SCIM URL and the token in force. Needs the directory scope.

        None when there's no such organization, or directory sync is off on the auth server.
        """
        data = await self._read(ORGANIZATIONS_DIRECTORY_SCOPE, _quoted(organization_id, "/scim"))
        return None if data is None else directory_sync_of(data)

    async def directory_token(
        self, organization_id: str, *, acting_user: str | None = None
    ) -> DirectoryToken:
        """Make its directory sync token, or replace it: the one before stops at once."""
        path = _quoted(organization_id, "/scim/token")
        data = await self._change(ORGANIZATIONS_DIRECTORY_SCOPE, path, {}, acting_user)
        return directory_token_of(data)

    async def revoke_directory_token(
        self, organization_id: str, *, acting_user: str | None = None
    ) -> bool:
        """Revoke its directory sync token; False when there was none."""
        path = _quoted(organization_id, "/scim/token/revoke")
        data = await self._change(ORGANIZATIONS_DIRECTORY_SCOPE, path, {}, acting_user)
        return isinstance(data, dict) and data.get("revoked") is True

    async def groups(self, organization_id: str, *, page: int | None = None) -> DirectoryGroupPage:
        """The groups its directory pushed, by name, 50 a page. Needs the accounts scope."""
        suffix = "" if page is None else f"?{urlencode({'page': str(page)})}"
        data = await self._read(
            ORGANIZATIONS_ACCOUNTS_SCOPE, _quoted(organization_id, f"/groups{suffix}")
        )
        if data is None:
            raise ManagementError("not_found", "There's no such organization.", status=404)
        return group_page_of(data)

    async def group_members(
        self, organization_id: str, group_id: str, *, page: int | None = None
    ) -> DirectoryGroupMembers | None:
        """A group and its managed members, 50 a page; None when it has no such group."""
        suffix = "" if page is None else f"?{urlencode({'page': str(page)})}"
        rest = f"/groups/{_segment(group_id)}/members{suffix}"
        data = await self._read(ORGANIZATIONS_ACCOUNTS_SCOPE, _quoted(organization_id, rest))
        return None if data is None else group_members_of(data)

    async def account_groups(
        self, organization_id: str, user_id: str
    ) -> tuple[DirectoryGroup, ...] | None:
        """The groups an account it manages is in; None when it manages no such account."""
        rest = f"/accounts/{_segment(user_id)}/groups"
        data = await self._read(ORGANIZATIONS_ACCOUNTS_SCOPE, _quoted(organization_id, rest))
        return None if data is None else groups_of(data)
