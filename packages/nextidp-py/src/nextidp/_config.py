from __future__ import annotations

import os
import re
from dataclasses import dataclass
from typing import TYPE_CHECKING, TypedDict
from urllib.parse import SplitResult, urlsplit

from nextidp.errors import IdpError

if TYPE_CHECKING:
    from collections.abc import Mapping, Sequence

RESOURCE_METADATA_PATH = "/.well-known/oauth-protected-resource"

_ABSOLUTE_URI = re.compile(r"[A-Za-z][A-Za-z0-9+.-]*:\S+")
_LOOPBACK_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})


@dataclass(frozen=True, slots=True)
class ResourceMetadata:
    """What the protected resource metadata (RFC 9728) lists besides the auth server."""

    scopes: Sequence[str] = ()
    """Listed as ``scopes_supported``; ``offline_access`` is left out."""
    name: str | None = None
    """Listed as ``resource_name``."""


class IdpOptions(TypedDict, total=False):
    """The settings ``Idp`` takes. Each falls back to its environment variable (in brackets)."""

    issuer: str
    """The auth server, also the OpenID issuer: ``https://auth.example.com`` (IDP_ISSUER)."""
    client_id: str
    """This API's or service's client ID (IDP_CLIENT_ID)."""
    client_secret: str
    """Its secret: for introspection, service tokens and token exchange (IDP_CLIENT_SECRET)."""
    audience: str
    """This API's URI exactly as the auth server lists it; every token must name it (IDP_AUDIENCE).

    Never taken from ``resource``, which is the API this service asks tokens *for*.
    """
    resource: str
    """The API a service token is for when a call names none (IDP_RESOURCE)."""
    accept_own_tokens: bool
    """Also accept an opaque token issued to this very client that doesn't name ``audience``."""
    resource_metadata: bool | ResourceMetadata
    """Publish this API's protected resource metadata (IDP_RESOURCE_METADATA=true)."""
    allow_http: bool
    """Allow an ``http://`` issuer that isn't on this machine (IDP_ALLOW_HTTP=true)."""
    env: Mapping[str, str]
    """Where the environment variables are read from. Default ``os.environ``."""


@dataclass(frozen=True, slots=True)
class ResourceMetadataConfig:
    url: str
    path: str
    scopes: tuple[str, ...]
    name: str | None


@dataclass(frozen=True, slots=True)
class ApiConfig:
    """The checked settings for verifying access tokens."""

    issuer: str
    audience: str
    client_id: str | None
    client_secret: str | None
    accept_own_tokens: bool
    resource_metadata: ResourceMetadataConfig | None


@dataclass(frozen=True, slots=True)
class ServiceConfig:
    """The checked settings for a service's own tokens and for token exchange."""

    issuer: str
    client_id: str
    client_secret: str
    resource: str | None


class _Settings:
    def __init__(self, options: IdpOptions) -> None:
        self.options = options
        self.env: Mapping[str, str] = options.get("env", os.environ)
        self.problems: list[str] = []

    def pick(self, name: str, variable: str) -> str | None:
        value = self.options.get(name)
        raw = value if isinstance(value, str) else self.env.get(variable)
        trimmed = raw.strip() if raw is not None else ""
        return trimmed or None

    def flag(self, name: str, variable: str) -> bool:
        value = self.options.get(name)
        if isinstance(value, bool):
            return value
        return (self.env.get(variable) or "").strip().lower() == "true"

    def issuer(self) -> str | None:
        label = "issuer (IDP_ISSUER)"
        value = self.pick("issuer", "IDP_ISSUER")
        if value is None:
            self.problems.append(f"{label} is required")
            return None
        url = _split(value)
        if url is None or url.scheme not in {"http", "https"} or not url.hostname:
            self.problems.append(f"{label} must be a URL like https://auth.example.com")
            return None
        if url.query or url.fragment or url.username is not None:
            self.problems.append(f"{label} must have no query, fragment or credentials")
            return None
        if (
            url.scheme == "http"
            and not _is_loopback(url)
            and not self.flag("allow_http", "IDP_ALLOW_HTTP")
        ):
            self.problems.append(
                f"{label} must be https, unless it's on this machine or allow_http is set"
            )
            return None
        return f"{url.scheme}://{url.netloc.lower()}{url.path}".rstrip("/")

    def absolute_uri(self, name: str, variable: str) -> str | None:
        value = self.pick(name, variable)
        if value is not None and not _ABSOLUTE_URI.fullmatch(value):
            self.problems.append(f"{name} ({variable}) must be an absolute URI")
            return None
        return value

    def fail(self) -> IdpError:
        return misconfigured("; ".join(self.problems))


def misconfigured(problem: str) -> IdpError:
    return IdpError("misconfigured", f"nextidp is misconfigured: {problem}.")


def _split(value: str) -> SplitResult | None:
    try:
        url = urlsplit(value)
        _ = url.port
    except ValueError:
        return None
    return url


def _is_loopback(url: SplitResult) -> bool:
    host = (url.hostname or "").lower()
    return host in _LOOPBACK_HOSTS or host.endswith(".localhost")


def is_absolute_uri(value: str) -> bool:
    return _ABSOLUTE_URI.fullmatch(value) is not None


def resolve_api_config(options: IdpOptions) -> ApiConfig:
    """The issuer and this API's audience; the client's credentials only for introspection."""
    settings = _Settings(options)
    issuer = settings.issuer()
    audience = settings.absolute_uri("audience", "IDP_AUDIENCE")
    if audience is None and not any(p.startswith("audience") for p in settings.problems):
        settings.problems.append(
            "audience (IDP_AUDIENCE) is required to check access tokens: this API's URI"
        )
    metadata = _resource_metadata(settings, audience) if audience else None
    if settings.problems or issuer is None or audience is None:
        raise settings.fail()
    return ApiConfig(
        issuer=issuer,
        audience=audience,
        client_id=settings.pick("client_id", "IDP_CLIENT_ID"),
        client_secret=settings.pick("client_secret", "IDP_CLIENT_SECRET"),
        accept_own_tokens=options.get("accept_own_tokens", False),
        resource_metadata=metadata,
    )


def resolve_service_config(options: IdpOptions) -> ServiceConfig:
    """The issuer and a confidential client's ID and secret."""
    settings = _Settings(options)
    issuer = settings.issuer()
    client_id = settings.pick("client_id", "IDP_CLIENT_ID")
    if client_id is None:
        settings.problems.append("client_id (IDP_CLIENT_ID) is required for service tokens")
    client_secret = settings.pick("client_secret", "IDP_CLIENT_SECRET")
    if client_secret is None:
        settings.problems.append(
            "client_secret (IDP_CLIENT_SECRET) is required for service tokens: "
            "a confidential client"
        )
    resource = settings.absolute_uri("resource", "IDP_RESOURCE")
    if settings.problems or issuer is None or client_id is None or client_secret is None:
        raise settings.fail()
    return ServiceConfig(
        issuer=issuer, client_id=client_id, client_secret=client_secret, resource=resource
    )


def resolve_issuer(options: IdpOptions) -> str:
    settings = _Settings(options)
    issuer = settings.issuer()
    if issuer is None:
        raise settings.fail()
    return issuer


def _resource_metadata(settings: _Settings, audience: str) -> ResourceMetadataConfig | None:
    option = settings.options.get("resource_metadata")
    if option is None:
        raw = (settings.env.get("IDP_RESOURCE_METADATA") or "").strip().lower()
        if raw not in {"", "true", "false"}:
            settings.problems.append(
                'resource_metadata (IDP_RESOURCE_METADATA) must be "true" or "false"'
            )
            return None
        option = raw == "true"
    if option is False:
        return None
    url = _split(audience)
    if url is None or url.scheme not in {"http", "https"} or url.query or url.fragment:
        settings.problems.append(
            "resource_metadata needs audience (IDP_AUDIENCE) to be an http(s) URL with no query, "
            "like https://mcp.example.com/mcp"
        )
        return None
    details = option if isinstance(option, ResourceMetadata) else ResourceMetadata()
    scopes = tuple(
        dict.fromkeys(
            scope.strip()
            for scope in details.scopes
            if scope.strip() and scope.strip() != "offline_access"
        )
    )
    if any(re.search(r"\s", scope) for scope in scopes):
        settings.problems.append("resource_metadata's scopes can't hold spaces")
    path = RESOURCE_METADATA_PATH + url.path.rstrip("/")
    name = details.name.strip() if details.name else None
    return ResourceMetadataConfig(
        url=f"{url.scheme}://{url.netloc}{path}", path=path, scopes=scopes, name=name or None
    )
