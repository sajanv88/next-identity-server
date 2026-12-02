from __future__ import annotations

import re
from http import HTTPStatus
from typing import TYPE_CHECKING, Self, Unpack

from nextidp import _clock
from nextidp._access_token import (
    AccessToken,
    MetadataAnswer,
    ResourceMetadataDocument,
    bearer_token,
    jwt_expiry,
    jwt_header,
    require_scopes,
    resource_metadata_answer,
    resource_metadata_document,
)
from nextidp._async.discovery import DiscoveryCache
from nextidp._async.http import Http
from nextidp._async.keys import KeyCache
from nextidp._async.service_auth import ServiceTokenAuth
from nextidp._async.token_cache import TokenCache
from nextidp._async.token_endpoint import client_credentials, exchange_access_token
from nextidp._async.verify import introspect, verify_jwt_access_token
from nextidp._config import (
    ApiConfig,
    IdpOptions,
    ServiceConfig,
    is_absolute_uri,
    misconfigured,
    resolve_api_config,
    resolve_issuer,
    resolve_service_config,
)
from nextidp._protocol import Discovery, Issued, cache_key, issued, sha256
from nextidp.errors import IdpError

if TYPE_CHECKING:
    from collections.abc import Sequence
    from types import TracebackType

    import httpx

_INTROSPECTION_KEEP_SECONDS = 60
_INTROSPECTION_MAX_KEPT = 1000
_SERVICE_TOKENS_MAX_KEPT = 100
_EXCHANGED_MAX_KEPT = 500


def _scope_of(scopes: Sequence[str]) -> str | None:
    listed = list(dict.fromkeys(scope.strip() for scope in scopes if scope.strip()))
    if any(re.search(r"\s", scope) for scope in listed):
        raise misconfigured("a scope can't hold spaces")
    return " ".join(sorted(listed)) or None


def _resource_of(resource: str | None) -> str | None:
    if resource is not None and not is_absolute_uri(resource):
        raise misconfigured("resource must be an absolute URI")
    return resource


class Idp:
    """An API's, MCP server's or service's side of OAuth with one auth server.

    Settings are checked on first use, so an ``Idp`` can be made where they aren't set yet.
    """

    def __init__(
        self, *, http_client: httpx.AsyncClient | None = None, **options: Unpack[IdpOptions]
    ) -> None:
        self._options = options
        self._http = Http(http_client)
        self._keys = KeyCache(self._http)
        self._discovery: DiscoveryCache | None = None
        self._api: ApiConfig | None = None
        self._service: ServiceConfig | None = None
        self._introspected: dict[str, tuple[AccessToken, float]] = {}
        self._service_tokens = TokenCache(_SERVICE_TOKENS_MAX_KEPT)
        self._exchanged = TokenCache(_EXCHANGED_MAX_KEPT)

    @property
    def api_config(self) -> ApiConfig:
        """The checked settings for verifying tokens; ``misconfigured`` names each problem."""
        if self._api is None:
            self._api = resolve_api_config(self._options)
        return self._api

    @property
    def service_config(self) -> ServiceConfig:
        """The checked settings for service tokens and token exchange."""
        if self._service is None:
            self._service = resolve_service_config(self._options)
        return self._service

    async def verify_access_token(self, token: str, *, scopes: Sequence[str] = ()) -> AccessToken:
        """Check an access token this API was called with, and that it has every scope.

        A JWT is checked against the issuer's keys, an opaque token by introspection. Raises
        ``IdpError`` ``invalid_token`` (401) or ``insufficient_scope`` (403), whose challenge
        names the scopes and the protected resource metadata; any other code means the token
        couldn't be checked right now.
        """
        config = self.api_config
        try:
            discovery = await self._discovery_cache().get()
            if jwt_header(token) is not None:
                checked = await verify_jwt_access_token(token, self._keys, discovery, config)
            else:
                checked = await self._introspect(discovery, config, token)
            require_scopes(checked, scopes)
        except IdpError as error:
            if error.is_token_error:
                raise self._refusal(error, scopes) from error
            raise
        return checked

    async def verify_bearer(
        self, authorization: str | None, *, scopes: Sequence[str] = ()
    ) -> AccessToken:
        """``verify_access_token`` for an ``Authorization`` header; none is ``missing_token``."""
        token = bearer_token(authorization)
        if token is None:
            missing = IdpError(
                "missing_token", "An access token is required.", status=HTTPStatus.UNAUTHORIZED
            )
            raise self._refusal(missing, scopes)
        return await self.verify_access_token(token, scopes=scopes)

    def resource_metadata_document(self) -> ResourceMetadataDocument:
        """This API's protected resource metadata (RFC 9728), which MCP clients read."""
        document = resource_metadata_document(self.api_config)
        if document is None:
            raise misconfigured("resource_metadata (IDP_RESOURCE_METADATA) is off")
        return document

    def resource_metadata_answer(self, method: str, path: str) -> MetadataAnswer | None:
        """The answer for a request to the metadata's path, or None for any other request."""
        return resource_metadata_answer(self.api_config, method, path)

    async def service_token(
        self, *, scopes: Sequence[str] = (), resource: str | None = None, fresh: bool = False
    ) -> str:
        """This service's own access token (client credentials), for ``resource`` or IDP_RESOURCE.

        Kept until a minute before it expires, per scopes and API; calls at the same time share
        one request, and a refusal (``service_token_failed``) isn't kept.
        """
        config = self.service_config
        scope = _scope_of(scopes)
        target = _resource_of(resource if resource is not None else config.resource)

        async def issue() -> Issued:
            discovery = await self._discovery_cache().get()
            response = await client_credentials(
                self._http, discovery, config, scope=scope, resource=target
            )
            return issued(response)

        return await self._service_tokens.get(cache_key(target, scope), issue, fresh=fresh)

    def drop_service_token(self, token: str) -> None:
        """Forget a service token, one an API refused, so the next call asks for a new one."""
        self._service_tokens.drop(token)

    def service_token_auth(
        self,
        *,
        scopes: Sequence[str] = (),
        resource: str | None = None,
        origins: Sequence[str] | None = None,
    ) -> ServiceTokenAuth:
        """An httpx auth that sends this service's token to ``origins`` (default: the origin of
        ``resource`` or IDP_RESOURCE) and nowhere else.
        """
        return ServiceTokenAuth(self, scopes=scopes, resource=resource, origins=origins)

    async def exchange_token(
        self,
        subject_token: str,
        *,
        resource: str,
        scopes: Sequence[str] = (),
        fresh: bool = False,
    ) -> str:
        """Trade the access token this API was called with for one meant for ``resource``
        (RFC 8693), with this service's credentials and within the auth server's policy for it.

        Kept until a minute before it expires and never past the token it came from; a refusal
        raises ``token_exchange_failed`` and isn't kept.
        """
        config = self.service_config
        if not resource:
            raise misconfigured("exchange_token needs resource")
        _resource_of(resource)
        target = resource
        scope = _scope_of(scopes)

        async def issue() -> Issued:
            discovery = await self._discovery_cache().get()
            response = await exchange_access_token(
                self._http,
                discovery,
                config,
                subject_token=subject_token,
                resource=target,
                scope=scope,
            )
            return issued(response, jwt_expiry(subject_token))

        key = cache_key(sha256(subject_token), target, scope)
        return await self._exchanged.get(key, issue, fresh=fresh)

    async def aclose(self) -> None:
        """Close the HTTP client, unless it was passed in."""
        await self._http.aclose()

    async def __aenter__(self) -> Self:
        return self

    async def __aexit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        traceback: TracebackType | None,
    ) -> None:
        await self.aclose()

    def _discovery_cache(self) -> DiscoveryCache:
        if self._discovery is None:
            self._discovery = DiscoveryCache(self._http, resolve_issuer(self._options))
        return self._discovery

    def _refusal(self, error: IdpError, scopes: Sequence[str]) -> IdpError:
        metadata = self.api_config.resource_metadata
        return IdpError(
            error.code,
            error.message,
            status=error.status,
            scopes=scopes or error.scopes,
            resource_metadata=metadata.url if metadata else None,
        )

    async def _introspect(self, discovery: Discovery, config: ApiConfig, token: str) -> AccessToken:
        key = sha256(token)
        now = _clock.now()
        cached = self._introspected.get(key)
        if cached is not None and cached[1] > now:
            return cached[0]
        checked = await introspect(self._http, discovery, config, token)
        if len(self._introspected) >= _INTROSPECTION_MAX_KEPT:
            for old, (_, until) in list(self._introspected.items()):
                if until <= now:
                    self._introspected.pop(old, None)
            if len(self._introspected) >= _INTROSPECTION_MAX_KEPT:
                self._introspected.pop(next(iter(self._introspected)), None)
        until = now + _INTROSPECTION_KEEP_SECONDS
        if checked.expires_at is not None:
            until = min(until, checked.expires_at)
        self._introspected[key] = (checked, until)
        return checked
