from __future__ import annotations

import re
from http import HTTPStatus
from typing import TYPE_CHECKING, NoReturn, Protocol

import httpx

from nextidp._config import misconfigured

if TYPE_CHECKING:
    from collections.abc import AsyncGenerator, Sequence

    from nextidp._config import ServiceConfig


class ServiceTokens(Protocol):
    """What ``ServiceTokenAuth`` needs of an ``Idp``."""

    @property
    def service_config(self) -> ServiceConfig:
        """The checked settings, for the default resource."""

    async def service_token(
        self, *, scopes: Sequence[str] = (), resource: str | None = None, fresh: bool = False
    ) -> str:
        """A kept or new service token."""

    def drop_service_token(self, token: str) -> None:
        """Forget a token an API refused."""


_DEFAULT_PORTS = {"http": 80, "https": 443}
_HTTP_URL = re.compile(r"https?://", re.IGNORECASE)


def _origin(url: httpx.URL) -> str | None:
    port = url.port or _DEFAULT_PORTS.get(url.scheme)
    if url.scheme not in _DEFAULT_PORTS or not url.host or port is None:
        return None
    return f"{url.scheme}://{url.host}:{port}"


def _origins(listed: Sequence[str]) -> frozenset[str]:
    origins: set[str] = set()
    for value in listed:
        try:
            origin = _origin(httpx.URL(value))
        except httpx.InvalidURL:
            origin = None
        if origin is None:
            raise misconfigured("service_token_auth's origins must be http(s) URLs")
        origins.add(origin)
    return frozenset(origins)


class ServiceTokenAuth(httpx.Auth):
    """Puts this service's token on every request of an httpx client to the allowed origins,
    and on no other request. When the API answers 401, the token is dropped and the request
    sent once more with a new one; a second 401 is the caller's.
    """

    def __init__(
        self,
        idp: ServiceTokens,
        *,
        scopes: Sequence[str] = (),
        resource: str | None = None,
        origins: Sequence[str] | None = None,
    ) -> None:
        self._idp = idp
        self._scopes = tuple(scopes)
        self._resource = resource
        target = resource if resource is not None else idp.service_config.resource
        if origins is None:
            origins = [target] if target and _HTTP_URL.match(target) else []
        self._allowed = _origins(origins)
        if not self._allowed:
            raise misconfigured(
                "service_token_auth needs origins, or an http(s) resource, "
                "to know where the token may go"
            )

    async def _token(self) -> str:
        return await self._idp.service_token(scopes=self._scopes, resource=self._resource)

    async def async_auth_flow(
        self, request: httpx.Request
    ) -> AsyncGenerator[httpx.Request, httpx.Response]:
        if _origin(request.url) not in self._allowed:
            yield request
            return
        token = await self._token()
        request.headers["Authorization"] = f"Bearer {token}"
        response = yield request
        if response.status_code == HTTPStatus.UNAUTHORIZED:
            self._idp.drop_service_token(token)
            renewed = await self._token()
            request.headers["Authorization"] = f"Bearer {renewed}"
            yield request

    def auth_flow(self, request: httpx.Request) -> NoReturn:  # noqa: ARG002
        message = (
            "Use nextidp.aio's ServiceTokenAuth with httpx.AsyncClient, "
            "and nextidp's with httpx.Client."
        )
        raise TypeError(message)
