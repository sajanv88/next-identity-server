"""A service's side of Next-Identity Server's management API.

Accounts are looked up at once. A sign-out, a disable or an enable is asked for, and waits for
an admin's approval: the answer is a request to check back on, not something done. The
service's own token (client credentials) is asked for per scope, kept, and renewed once if the
API refuses it.
"""

from __future__ import annotations

from http import HTTPStatus
from typing import TYPE_CHECKING, Unpack
from urllib.parse import quote, urlencode

from nextidp._async.http import Http, RequestFailedError
from nextidp._async.idp import Idp
from nextidp._management import (
    MANAGE_SCOPE,
    READ_SCOPE,
    ManagedRequest,
    ManagedRequestPage,
    ManagedRequestStatus,
    ManagedUser,
    api_url,
    iso,
    page_of,
    refusal_of,
    request_of,
    user_of,
)
from nextidp.errors import IdpError

if TYPE_CHECKING:
    from collections.abc import Mapping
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

    @property
    def url(self) -> str:
        """The management API's address; settings are checked on first use."""
        if self._url is None:
            self._url = api_url(self._idp.service_config.issuer, self._url_option)
        return self._url

    async def _call(
        self, scope: str, path: str, body: Mapping[str, object] | None = None
    ) -> Answer:
        """A GET of ``path``, or a POST of ``body`` to it, with the token for ``scope``.

        A refused token is dropped and the call made once more with a new one.
        """
        url = f"{self.url}{path}"

        async def sent(token: str) -> Answer:
            headers = {"Authorization": f"Bearer {token}"}
            try:
                if body is None:
                    return await self._http.get(url, headers)
                return await self._http.post_json(url, body, headers)
            except RequestFailedError:
                # The HTTP error isn't chained: it holds the request, and its Authorization.
                pass
            raise IdpError("management_unavailable", "The management API didn't answer.")

        token = await self._idp.service_token(scopes=[scope], resource=self.url)
        answer = await sent(token)
        if answer.status != HTTPStatus.UNAUTHORIZED:
            return answer
        self._idp.drop_service_token(token)
        fresh = await self._idp.service_token(scopes=[scope], resource=self.url, fresh=True)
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
        path = f"/requests/{quote(request_id, safe='')}"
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
