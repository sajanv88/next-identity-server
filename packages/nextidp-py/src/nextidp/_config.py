from __future__ import annotations

import os
import re
from dataclasses import dataclass
from typing import TYPE_CHECKING, Literal, TypedDict
from urllib.parse import SplitResult, urlsplit

from nextidp._return_path import safe_path
from nextidp._webhook import WebhookConfig
from nextidp.errors import IdpError

if TYPE_CHECKING:
    from collections.abc import Callable, Mapping, Sequence

RESOURCE_METADATA_PATH = "/.well-known/oauth-protected-resource"

_ABSOLUTE_URI = re.compile(r"[A-Za-z][A-Za-z0-9+.-]*:\S+")
_LOOPBACK_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})
_BASE_PATH = re.compile(r"/[A-Za-z0-9._~-]+(?:/[A-Za-z0-9._~-]+)*")
_COOKIE_PREFIX = re.compile(r"[A-Za-z0-9._-]{1,32}")
_MIN_SECRET_LENGTH = 32
_MIN_SESSION_MAX_AGE = 60
_SEVEN_DAYS = 7 * 24 * 60 * 60

DEFAULT_SCOPES = ("openid", "profile", "email", "offline_access")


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
    app_url: str
    """For sign-in: this app's own origin, ``https://app.example.com`` (IDP_APP_URL)."""
    secret: str | Sequence[str]
    """For sign-in: at least 32 characters, encrypting this app's cookies (IDP_SECRET). A list
    rotates it: the first encrypts, every one decrypts (IDP_SECRET, comma-separated).
    """
    scopes: str | Sequence[str]
    """What to ask for. Default ``openid profile email offline_access`` (IDP_SCOPES)."""
    base_path: str
    """Where nextidp's routes live. Default ``/auth``, so the redirect URI is
    ``<app_url>/auth/callback``.
    """
    after_sign_in: str
    """Where a sign-in lands when it wasn't asked to return somewhere. Default ``/``."""
    after_sign_out: str
    """Where sign-out lands, and the post-logout redirect URI at the auth server. Default ``/``."""
    error_path: str
    """Where a failed sign-in lands, with ``?error=<code>``. Default ``/``."""
    sign_out_of_idp: bool
    """Sign out of the auth server too, by default; a form field can still choose."""
    reauthenticate_after_sign_out: bool
    """After a sign-out, the next sign-in asks for the password again (``prompt=login``)."""
    userinfo: bool
    """Also read the email, name and picture from userinfo after a sign-in."""
    pushed_authorization: bool | Literal["auto"]
    """Push each sign-in's parameters first (RFC 9126): True, False (default) or ``"auto"``."""
    session_max_age: int
    """How long the session cookie lasts, in seconds, renewed at each refresh. Default 7 days."""
    cookie_prefix: str
    """The start of this app's cookie names. Default ``nextidp``."""
    on_error: Callable[[IdpError], None]
    """Told about every sign-in, refresh or setting that failed. Default: one log line."""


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


@dataclass(frozen=True, slots=True)
class CookieNames:
    session: str
    flow: str
    signed_out: str


@dataclass(frozen=True, slots=True, kw_only=True)
class IdpConfig:
    """The checked settings for signing people in."""

    issuer: str
    client_id: str
    client_secret: str | None
    app_url: str
    secrets: tuple[str, ...]
    scope: str
    resource: str | None
    base_path: str
    redirect_uri: str
    after_sign_in: str
    after_sign_out: str
    post_logout_redirect_uri: str
    error_path: str
    sign_out_of_idp: bool
    reauthenticate_after_sign_out: bool
    userinfo: bool
    pushed_authorization: bool | Literal["auto"]
    session_max_age: int
    secure: bool
    cookies: CookieNames
    backchannel_logout_uri: str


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
        return self.http_url("issuer", "IDP_ISSUER", "https://auth.example.com")

    def http_url(self, name: str, variable: str, example: str) -> str | None:
        label = f"{name} ({variable})"
        value = self.pick(name, variable)
        if value is None:
            self.problems.append(f"{label} is required")
            return None
        url = _split(value)
        if url is None or url.scheme not in {"http", "https"} or not url.hostname:
            self.problems.append(f"{label} must be a URL like {example}")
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

    def path(self, name: str, default: str) -> str:
        value = self.options.get(name)
        if not isinstance(value, str):
            return default
        safe = safe_path(value)
        if safe is None:
            self.problems.append(f"{name} must be a path of this app, like /dashboard")
        return safe or default

    def secrets(self) -> tuple[str, ...]:
        option = self.options.get("secret")
        if option is None:
            listed: Sequence[str] = (self.env.get("IDP_SECRET") or "").split(",")
        elif isinstance(option, str):
            listed = [option]
        else:
            listed = list(option)
        secrets = tuple(secret.strip() for secret in listed if secret.strip())
        if not secrets:
            self.problems.append("secret (IDP_SECRET) is required")
        if any(len(secret) < _MIN_SECRET_LENGTH for secret in secrets):
            self.problems.append(
                f"secret (IDP_SECRET) must be at least {_MIN_SECRET_LENGTH} characters"
            )
        return secrets

    def scope(self) -> str:
        option = self.options.get("scopes")
        raw = option if option is not None else self.env.get("IDP_SCOPES")
        if raw is None or (isinstance(raw, str) and not raw.strip()):
            listed = list(DEFAULT_SCOPES)
        else:
            listed = raw.split() if isinstance(raw, str) else [each for each in raw if each]
        if "openid" not in listed:
            self.problems.append("scopes (IDP_SCOPES) must include openid")
        return " ".join(dict.fromkeys(listed))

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


def resolve_webhook_config(options: IdpOptions) -> WebhookConfig:
    """The issuer, and the service's client ID webhooks are addressed to."""
    settings = _Settings(options)
    issuer = settings.issuer()
    client_id = settings.pick("client_id", "IDP_CLIENT_ID")
    if client_id is None:
        settings.problems.append(
            "client_id (IDP_CLIENT_ID) is required for webhooks: they're addressed to it"
        )
    if settings.problems or issuer is None or client_id is None:
        raise settings.fail()
    return WebhookConfig(issuer=issuer, client_id=client_id)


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


def resolve_config(options: IdpOptions) -> IdpConfig:
    """The checked settings for signing people in; ``misconfigured`` names every problem."""
    settings = _Settings(options)
    issuer = settings.issuer()
    app_url = settings.http_url("app_url", "IDP_APP_URL", "https://app.example.com")
    if app_url is not None and urlsplit(app_url).path not in {"", "/"}:
        settings.problems.append(
            "app_url (IDP_APP_URL) must be an origin, like https://app.example.com"
        )
    client_id = settings.pick("client_id", "IDP_CLIENT_ID")
    if client_id is None:
        settings.problems.append("client_id (IDP_CLIENT_ID) is required")
    secrets = settings.secrets()
    scope = settings.scope()
    resource = settings.absolute_uri("resource", "IDP_RESOURCE")
    base_path = options.get("base_path", "/auth")
    if not _BASE_PATH.fullmatch(base_path):
        settings.problems.append("base_path must be a path like /auth, without a trailing slash")
    after_sign_in = settings.path("after_sign_in", "/")
    after_sign_out = settings.path("after_sign_out", "/")
    error_path = settings.path("error_path", "/")
    pushed = options.get("pushed_authorization", False)
    if pushed not in {True, False, "auto"}:
        settings.problems.append('pushed_authorization must be True, False or "auto"')
    max_age = options.get("session_max_age", _SEVEN_DAYS)
    if isinstance(max_age, bool) or not isinstance(max_age, int) or max_age < _MIN_SESSION_MAX_AGE:
        settings.problems.append("session_max_age must be a whole number of seconds, at least 60")
    prefix = options.get("cookie_prefix", "nextidp")
    if not _COOKIE_PREFIX.fullmatch(prefix):
        settings.problems.append(
            "cookie_prefix may hold letters, digits, dots, dashes and underscores only"
        )
    if settings.problems or issuer is None or app_url is None or client_id is None:
        raise settings.fail()
    origin = app_url.rstrip("/")
    secure = origin.startswith("https://")
    host = "__Host-" if secure else ""
    return IdpConfig(
        issuer=issuer,
        client_id=client_id,
        client_secret=settings.pick("client_secret", "IDP_CLIENT_SECRET"),
        app_url=origin,
        secrets=secrets,
        scope=scope,
        resource=resource,
        base_path=base_path,
        redirect_uri=f"{origin}{base_path}/callback",
        after_sign_in=after_sign_in,
        after_sign_out=after_sign_out,
        post_logout_redirect_uri=f"{origin}{after_sign_out}",
        error_path=error_path,
        sign_out_of_idp=options.get("sign_out_of_idp", False),
        reauthenticate_after_sign_out=options.get("reauthenticate_after_sign_out", False),
        userinfo=options.get("userinfo", False),
        pushed_authorization=pushed,
        session_max_age=max_age,
        secure=secure,
        cookies=CookieNames(
            session=f"{host}{prefix}.session",
            flow=f"{host}{prefix}.flow",
            signed_out=("__Secure-" if secure else "") + f"{prefix}.signed-out",
        ),
        backchannel_logout_uri=f"{origin}{base_path}/backchannel-logout",
    )
