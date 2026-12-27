from __future__ import annotations

import hmac
import json
import logging
from dataclasses import dataclass, field
from http import HTTPStatus
from typing import TYPE_CHECKING
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from nextidp import _clock
from nextidp._async.backend import CookieBackend, Loaded, SessionBackend
from nextidp._async.id_token import verify_id_token
from nextidp._async.logout_token import verify_logout_token
from nextidp._async.store import SessionStore, StoreBackend
from nextidp._async.token_endpoint import (
    exchange_code,
    fetch_userinfo,
    push_authorization_request,
    refresh_tokens,
    revoke_refresh_token,
)
from nextidp._compat_async import Lock, Route
from nextidp._cookies import (
    apply_set_cookies,
    clear_cookie,
    parse_cookies,
    read_cookie,
    write_cookie,
)
from nextidp._pkce import challenge_for, random_token
from nextidp._protocol import Client, Discovery, TokenResponse
from nextidp._return_path import (
    login_hint_from,
    organization_from,
    prompt_from,
    safe_path,
    ui_locales_from,
)
from nextidp._sealed import Sealer
from nextidp._session import (
    FLOW_MAX_AGE,
    FLOW_PURPOSE,
    Flow,
    Profile,
    Session,
    StoredSession,
    parse_flow,
    profile_from,
    to_session,
)
from nextidp._web import WebRequest, WebResponse, plain, redirect, unavailable
from nextidp.errors import IdpError, SignInErrorCode

if TYPE_CHECKING:
    from collections.abc import Callable, Mapping, Sequence

    from nextidp._async.discovery import DiscoveryCache
    from nextidp._async.http import Http
    from nextidp._async.keys import KeyCache
    from nextidp._config import IdpConfig

_SIGNED_OUT_MAX_AGE = 30 * 24 * 60 * 60
_REFRESH_SHARE_SECONDS = 30
logger = logging.getLogger("nextidp")
_REFUSED = frozenset({HTTPStatus.BAD_REQUEST, HTTPStatus.UNAUTHORIZED})


@dataclass(frozen=True, slots=True)
class Refreshed:
    """The session after ``refresh_if_needed``, and what to tell the browser and the request."""

    session: Session | None
    set_cookies: list[str] = field(default_factory=list)
    """Set-Cookie headers for the response: a new session, or the old one expired."""
    cookie_header: str | None = None
    """The Cookie header the rest of this request should see, when the cookies changed."""


@dataclass(slots=True)
class _Refresh:
    lock: Lock = field(default_factory=Lock)
    result: StoredSession | None = None
    error: IdpError | None = None
    until: float = 0.0
    signed_out: bool = False
    """Set by a sign-out while the refresh is under way: it then refuses, and what it brought
    is revoked."""


def _signed_out() -> IdpError:
    """What a refresh answers once its session signed out: a refusal, so it ends wherever it's
    sent."""
    return IdpError("refresh_failed", "The session was signed out.", status=HTTPStatus.UNAUTHORIZED)


def _id_token_of(tokens: TokenResponse) -> str:
    if not tokens.id_token:
        raise IdpError("invalid_id_token", "No ID token came back: was openid asked for?")
    return tokens.id_token


def _json(status: int, error: str | None = None) -> WebResponse:
    body = json.dumps({"error": error}).encode() if error else b""
    headers = [("Cache-Control", "no-store"), ("Content-Type", "application/json")]
    return WebResponse(status, headers, body)


def _same(left: str, right: str) -> bool:
    return hmac.compare_digest(left.encode(), right.encode())


def _with_query(url: str, query: Mapping[str, str]) -> str:
    parts = urlsplit(url)
    return urlunsplit((parts.scheme, parts.netloc, parts.path, urlencode(query), ""))


class SignIn:
    """An app's side of sign-in: its routes, its sessions and their refresh."""

    def __init__(
        self,
        config: IdpConfig,
        *,
        http: Http,
        discovery: DiscoveryCache,
        keys: KeyCache,
        report: Callable[[IdpError], None],
        store: SessionStore | None = None,
    ) -> None:
        self.config = config
        self._http = http
        self._discovery = discovery
        self._keys = keys
        self._report = report
        self._sealer = Sealer(config.secrets)
        self._client = Client(config.client_id, config.client_secret)
        self._store_backend = (
            StoreBackend(
                store,
                self._sealer,
                cookie=config.cookies.session,
                secure=config.secure,
                max_age=config.session_max_age,
                client_id=config.client_id,
            )
            if store is not None
            else None
        )
        self.backend: SessionBackend = self._store_backend or CookieBackend(
            self._sealer,
            cookie=config.cookies.session,
            secure=config.secure,
            max_age=config.session_max_age,
        )
        self._guard = Lock()
        self._refreshing: dict[str, _Refresh] = {}

    @property
    def sealer(self) -> Sealer:
        return self._sealer

    async def handle(self, request: WebRequest) -> WebResponse:
        """Answer the routes under ``base_path``: ``GET /login``, ``GET /callback``,
        ``POST /logout``, ``POST /refresh``, and with a store ``POST /backchannel-logout``.
        Anything else under it is a 404.
        """
        path = request.path()
        prefix = f"{self.config.base_path}/"
        route = path[len(self.config.base_path) :] if path.startswith(prefix) else None
        routes: dict[str, tuple[str, Route]] = {
            "/login": ("GET", self._login),
            "/callback": ("GET", self._callback),
            "/logout": ("POST", self._logout),
            "/refresh": ("POST", self._refresh),
        }
        if self._store_backend is not None:
            routes["/backchannel-logout"] = ("POST", self._backchannel_logout)
        if route not in routes:
            return plain(HTTPStatus.NOT_FOUND, "Not found")
        allowed, run = routes[route]
        if request.method.upper() != allowed:
            return plain(HTTPStatus.METHOD_NOT_ALLOWED, "Method not allowed", {"Allow": allowed})
        return await run(request)

    async def get_session(self, cookie_header: str | None) -> Session | None:
        """The signed-in session, or None. Doesn't refresh: see ``refresh_if_needed``."""
        loaded = await self.backend.load(parse_cookies(cookie_header))
        return to_session(loaded.stored) if loaded else None

    async def refresh_if_needed(self, cookie_header: str | None, *, leeway: int = 60) -> Refreshed:
        """The session, refreshed first when its access token expires within ``leeway``
        seconds. Use it where cookies can be written: middleware, a route.
        """
        jar = parse_cookies(cookie_header)
        loaded = await self.backend.load(jar)
        if loaded is None:
            return Refreshed(None)
        stored = loaded.stored
        if not stored.refresh_token or stored.access_token_expires_at - _clock.now() > leeway:
            return Refreshed(to_session(stored))
        try:
            fresh = await self._refresh_stored(stored)
            set_cookies = await self.backend.update(jar, loaded, fresh)
            # A sign-out between the refresh and the write: the write mustn't bring it back.
            if self._signed_out_since(stored.refresh_token):
                raise _signed_out()
        except IdpError as error:
            self._report(error)
            if error.status not in _REFUSED:
                return Refreshed(to_session(stored))
            # Signed out: nothing another instance wrote may keep it.
            if not self._signed_out_since(stored.refresh_token):
                elsewhere = await self._refreshed_elsewhere(jar, stored)
                if elsewhere is not None:
                    return Refreshed(to_session(elsewhere.stored))
            removed = await self.backend.remove(jar)
            return Refreshed(None, removed, apply_set_cookies(cookie_header, removed))
        return Refreshed(
            to_session(fresh), set_cookies, apply_set_cookies(cookie_header, set_cookies)
        )

    async def user_info(self, access_token: str) -> dict[str, object]:
        """The userinfo endpoint's claims for an access token."""
        return await fetch_userinfo(self._http, await self._discovery.get(), access_token)

    def sign_in_path(
        self,
        return_to: str | None = None,
        *,
        prompt: str | None = None,
        reauthenticate: bool = True,
        login_hint: str | None = None,
        ui_locales: str | Sequence[str] | None = None,
        organization: str | None = None,
    ) -> str:
        """The path that starts a sign-in and returns to ``return_to`` (a path of this app).
        ``reauthenticate=False`` is for a "Create account" link, which mustn't ask for a
        password again after a sign-out. ``login_hint`` names who is signing in, usually their
        email: Next-Identity Server sends someone whose company signs them in straight there.
        ``ui_locales`` are the languages to show sign-in in, best first. ``organization`` is
        the platform's id of the organization someone is signing in to: the sign-in page shows
        its name and its company sign-in first.
        """
        query: dict[str, str] = {}
        safe = safe_path(return_to)
        allowed = prompt_from(prompt)
        hint = login_hint_from(login_hint)
        languages = ui_locales_from(ui_locales)
        named = organization_from(organization)
        if safe:
            query["returnTo"] = safe
        if allowed:
            query["prompt"] = allowed
        if hint:
            query["login_hint"] = hint
        if languages:
            query["ui_locales"] = languages
        if named:
            query["organization"] = named
        if not reauthenticate:
            query["reauthenticate"] = "false"
        login = f"{self.config.base_path}/login"
        return f"{login}?{urlencode(query)}" if query else login

    def _error_redirect(self, code: SignInErrorCode, set_cookies: list[str]) -> WebResponse:
        parts = urlsplit(f"{self.config.app_url}{self.config.error_path}")
        query = [
            (name, value)
            for name, value in parse_qsl(parts.query, keep_blank_values=True)
            if name != "error"
        ]
        query.append(("error", code))
        target = urlunsplit(
            (parts.scheme, parts.netloc, parts.path, urlencode(query), parts.fragment)
        )
        return redirect(target, HTTPStatus.SEE_OTHER, set_cookies)

    def _from_this_app(self, request: WebRequest) -> bool:
        origin = request.header("origin")
        if origin:
            return origin == self.config.app_url
        return request.header("sec-fetch-site") == "same-origin"

    def _prompt_of(
        self, request: WebRequest, query: Mapping[str, str]
    ) -> tuple[str | None, list[str]]:
        signed_out = self.config.cookies.signed_out
        jar = parse_cookies(request.header("cookie"))
        marked = signed_out in jar

        def clear() -> list[str]:
            return clear_cookie(
                jar, signed_out, secure=self.config.secure, path=self.config.base_path
            )

        asked = prompt_from(query.get("prompt"))
        if asked:
            used_up = marked and "login" in asked.split()
            return asked, clear() if used_up else []
        if query.get("reauthenticate") == "false" or not marked:
            return None, []
        return ("login" if self.config.reauthenticate_after_sign_out else None), clear()

    async def _login(self, request: WebRequest) -> WebResponse:
        query = request.query()
        return_to = safe_path(query.get("returnTo")) or self.config.after_sign_in
        prompt, set_cookies = self._prompt_of(request, query)
        try:
            discovery = await self._discovery.get()
        except IdpError as error:
            self._report(error)
            return unavailable()
        flow = Flow(random_token(), random_token(), random_token(), return_to)
        parameters = {
            "response_type": "code",
            "client_id": self.config.client_id,
            "redirect_uri": self.config.redirect_uri,
            "scope": self.config.scope,
            "state": flow.state,
            "nonce": flow.nonce,
            "code_challenge": challenge_for(flow.verifier),
            "code_challenge_method": "S256",
        }
        if self.config.resource:
            parameters["resource"] = self.config.resource
        if prompt:
            parameters["prompt"] = prompt
        hint = login_hint_from(query.get("login_hint"))
        if hint:
            parameters["login_hint"] = hint
        languages = ui_locales_from(query.get("ui_locales"))
        if languages:
            parameters["ui_locales"] = languages
        organization = organization_from(query.get("organization"))
        if organization:
            parameters["organization"] = organization
        authorize = discovery.authorization_endpoint
        setting = self.config.pushed_authorization
        push = discovery.pushed_authorization_request_endpoint if setting is not False else None
        if setting is True and push is None:
            self._report(
                IdpError(
                    "pushed_authorization_failed",
                    "pushed_authorization is True, and the auth server doesn't advertise "
                    "pushed_authorization_request_endpoint.",
                )
            )
            return unavailable()
        if push is not None:
            try:
                request_uri = await push_authorization_request(
                    self._http, push, self._client, parameters
                )
            except IdpError as error:
                self._report(error)
                return unavailable()
            location = _with_query(
                authorize, {"client_id": self.config.client_id, "request_uri": request_uri}
            )
        else:
            location = _with_query(authorize, parameters)
        sealed = self._sealer.seal(flow.payload(), FLOW_PURPOSE, FLOW_MAX_AGE)
        # Against the request's cookies, so a flow cookie an earlier sign-in left is replaced,
        # chunks and all, and never read in place of this one.
        flow_cookie = write_cookie(
            parse_cookies(request.header("cookie")),
            self.config.cookies.flow,
            sealed,
            secure=self.config.secure,
            max_age=FLOW_MAX_AGE,
        )
        return redirect(location, HTTPStatus.FOUND, [*flow_cookie, *set_cookies])

    async def _callback(self, request: WebRequest) -> WebResponse:
        jar = parse_cookies(request.header("cookie"))
        done = clear_cookie(jar, self.config.cookies.flow, secure=self.config.secure)
        flow = parse_flow(
            self._sealer.unseal(read_cookie(jar, self.config.cookies.flow), FLOW_PURPOSE)
        )
        query = request.query()
        if flow is None:
            return self._error_redirect("expired", done)
        if not _same(query.get("state", ""), flow.state):
            return self._error_redirect("state_mismatch", done)
        refusal = query.get("error")
        if refusal:
            return self._error_redirect(
                "access_denied" if refusal == "access_denied" else "token_failed", done
            )
        code = query.get("code")
        if not code:
            return self._error_redirect("token_failed", done)
        try:
            discovery = await self._discovery.get()
            tokens = await exchange_code(
                self._http,
                discovery,
                self._client,
                code=code,
                verifier=flow.verifier,
                redirect_uri=self.config.redirect_uri,
                resource=self.config.resource,
            )
            claims = await self._verify(discovery, _id_token_of(tokens), flow.nonce)
            profile = await self._profile_for(discovery, tokens.access_token, claims.get("sub"))
            session = await self.backend.create(
                jar, self._stored_from(tokens, claims, None, profile)
            )
        except IdpError as error:
            self._report(error)
            code_of: SignInErrorCode = (
                "invalid_id_token" if error.code == "invalid_id_token" else "token_failed"
            )
            return self._error_redirect(code_of, done)
        location = f"{self.config.app_url}{flow.return_to}"
        return redirect(location, HTTPStatus.FOUND, [*done, *session])

    async def _logout(self, request: WebRequest) -> WebResponse:
        if not self._from_this_app(request):
            return plain(HTTPStatus.FORBIDDEN, "Forbidden")
        choice = (request.form() or {}).get("signOutOfIdp")
        sign_out_of_idp = {"true": True, "false": False}.get(
            choice or "", self.config.sign_out_of_idp
        )
        jar = parse_cookies(request.header("cookie"))
        loaded = await self.backend.load(jar)
        stored = loaded.stored if loaded else None
        # Ended before the session is removed: a refresh finishing meanwhile then sees the mark.
        revoke: list[str] = []
        if stored is not None and stored.refresh_token:
            revoke = [stored.refresh_token, *await self._end_shared_refreshes(stored.refresh_token)]
        cleared = await self.backend.remove(jar)
        if self.config.reauthenticate_after_sign_out:
            cleared += write_cookie(
                {},
                self.config.cookies.signed_out,
                "1",
                secure=self.config.secure,
                max_age=_SIGNED_OUT_MAX_AGE,
                path=self.config.base_path,
            )
        home = f"{self.config.app_url}{self.config.after_sign_out}"
        discovery: Discovery | None = None
        try:
            discovery = await self._discovery.get()
        except IdpError as error:
            self._report(error)
        if discovery is not None:
            for token in revoke:
                await revoke_refresh_token(self._http, discovery, self._client, token)
        end_session = discovery.end_session_endpoint if discovery is not None else None
        if sign_out_of_idp and stored is not None and stored.id_token and end_session:
            location = _with_query(
                end_session,
                {
                    "id_token_hint": stored.id_token,
                    "client_id": self.config.client_id,
                    "post_logout_redirect_uri": self.config.post_logout_redirect_uri,
                },
            )
            return redirect(location, HTTPStatus.SEE_OTHER, cleared)
        return redirect(home, HTTPStatus.SEE_OTHER, cleared)

    async def _refresh(self, request: WebRequest) -> WebResponse:
        if not self._from_this_app(request):
            return plain(HTTPStatus.FORBIDDEN, "Forbidden")
        return_to = safe_path((request.form() or {}).get("returnTo")) or self.config.after_sign_in
        jar = parse_cookies(request.header("cookie"))
        loaded = await self.backend.load(jar)
        back = f"{self.config.app_url}{return_to}"
        if loaded is None or not loaded.stored.refresh_token:
            return self._error_redirect("refresh_failed", [])
        try:
            fresh = await self._refresh_stored(loaded.stored)
            written = await self.backend.update(jar, loaded, fresh)
            if self._signed_out_since(loaded.stored.refresh_token):
                raise _signed_out()
        except IdpError as error:
            self._report(error)
            if error.status not in _REFUSED:
                return self._error_redirect("refresh_failed", [])
            signed_out = self._signed_out_since(loaded.stored.refresh_token)
            if not signed_out and await self._refreshed_elsewhere(jar, loaded.stored) is not None:
                return redirect(back, HTTPStatus.SEE_OTHER)
            return self._error_redirect("refresh_failed", await self.backend.remove(jar))
        return redirect(back, HTTPStatus.SEE_OTHER, written)

    async def _backchannel_logout(self, request: WebRequest) -> WebResponse:
        """The auth server ended a session (OIDC Back-Channel Logout 1.0): a POST from it, not
        a browser, so no Origin check; the signed logout token is the proof.
        """
        backend = self._store_backend
        token = (request.form() or {}).get("logout_token")
        if backend is None or not token:
            return _json(HTTPStatus.BAD_REQUEST, "invalid_request")
        try:
            discovery = await self._discovery.get()
            logout = await verify_logout_token(
                token,
                self._keys,
                discovery.jwks_uri,
                issuer=discovery.issuer,
                client_id=self.config.client_id,
                algorithms=discovery.id_token_signing_alg_values_supported,
            )
        except IdpError as error:
            self._report(error)
            return _json(HTTPStatus.BAD_REQUEST, "invalid_request")
        try:
            await backend.end_idp_session(sid=logout.sid, sub=logout.sub)
        except Exception:
            logger.exception("nextidp: the session store failed during a back-channel logout")
            return _json(HTTPStatus.INTERNAL_SERVER_ERROR, "server_error")
        return _json(HTTPStatus.OK)

    async def _verify(
        self, discovery: Discovery, id_token: str, nonce: str | None = None
    ) -> dict[str, object]:
        return await verify_id_token(
            id_token,
            self._keys,
            discovery.jwks_uri,
            issuer=discovery.issuer,
            client_id=self.config.client_id,
            algorithms=discovery.id_token_signing_alg_values_supported,
            nonce=nonce,
        )

    def _stored_from(
        self,
        tokens: TokenResponse,
        claims: Mapping[str, object],
        previous: StoredSession | None,
        profile: Profile | None,
    ) -> StoredSession:
        return StoredSession(
            claims=claims,
            access_token=tokens.access_token,
            access_token_expires_at=int(_clock.now()) + (tokens.expires_in or 0),
            refresh_token=tokens.refresh_token or (previous.refresh_token if previous else None),
            id_token=tokens.id_token or (previous.id_token if previous else None),
            scope=tokens.scope or (previous.scope if previous else None),
            profile=profile or (previous.profile if previous else None),
        )

    async def _profile_for(
        self, discovery: Discovery, access_token: str, sub: object
    ) -> Profile | None:
        """The email, name and picture from userinfo, best effort: a failure is reported and
        gives nothing, and so does an answer about anyone but ``sub`` (OIDC Core 5.3.4).
        """
        if not self.config.userinfo:
            return None
        try:
            answer = await fetch_userinfo(self._http, discovery, access_token)
        except IdpError as error:
            self._report(error)
            return None
        if not isinstance(sub, str) or answer.get("sub") != sub:
            self._report(IdpError("userinfo_failed", "The userinfo answer is for another subject."))
            return None
        return profile_from(answer)

    async def _refresh_stored(self, stored: StoredSession) -> StoredSession:
        """New tokens for a session. The auth server rotates refresh tokens, so requests in
        this process that carry the same one share one refresh, and its result for 30 seconds.
        """
        refresh_token = stored.refresh_token
        if not refresh_token:
            raise IdpError("refresh_failed", "There's no refresh token.")
        async with self._guard:
            self._prune_refreshes(_clock.now())
            shared = self._refreshing.setdefault(refresh_token, _Refresh())
        async with shared.lock:
            if shared.error is not None:
                raise shared.error
            if shared.result is not None:
                return shared.result
            try:
                fresh = await self._refreshed(stored, refresh_token)
            except IdpError as failure:
                async with self._guard:
                    signed_out = shared.signed_out
                    if signed_out:
                        shared.error = _signed_out()
                        shared.until = _clock.now() + _REFRESH_SHARE_SECONDS
                    else:
                        shared.error = failure
                        if self._refreshing.get(refresh_token) is shared:
                            del self._refreshing[refresh_token]
                if signed_out:
                    raise _signed_out() from None
                raise
            # Published under the guard, so a sign-out finds it either under way (and marks it)
            # or done (and sees the token it brought).
            async with self._guard:
                signed_out = shared.signed_out
                if signed_out:
                    shared.error = _signed_out()
                else:
                    shared.result = fresh
                shared.until = _clock.now() + _REFRESH_SHARE_SECONDS
            if signed_out:
                if fresh.refresh_token:
                    await self._revoke_quietly(fresh.refresh_token)
                raise _signed_out()
            return fresh

    def _signed_out_since(self, refresh_token: str | None) -> bool:
        """Whether a sign-out ended the session this refresh token belongs to, since it was read."""
        entry = self._refreshing.get(refresh_token) if refresh_token else None
        return entry is not None and entry.signed_out

    def _prune_refreshes(self, now: float) -> None:
        """Drops what's past its 30 seconds; a refresh under way has no end yet and stays. The
        caller holds the guard."""
        for key, entry in list(self._refreshing.items()):
            if entry.until and entry.until <= now:
                del self._refreshing[key]

    async def _end_shared_refreshes(self, refresh_token: str) -> list[str]:
        """Ends what refresh sharing keeps for a session that signs out with ``refresh_token``.

        Every refresh linked to it, before or after, is refused until it would have been dropped
        anyway, the signing-out token included, so an old cookie can't refresh its way back in,
        even before the revocations reach the auth server; a refresh still under way is marked,
        and refuses when it lands. Returns the chain's other refresh tokens, to revoke as well.
        """
        async with self._guard:
            now = _clock.now()
            self._prune_refreshes(now)
            chain = {refresh_token}
            grown = True
            while grown:
                grown = False
                for key, entry in list(self._refreshing.items()):
                    following = entry.result.refresh_token if entry.result else None
                    if key not in chain and (following is None or following not in chain):
                        continue
                    for linked in (key, following):
                        if linked and linked not in chain:
                            chain.add(linked)
                            grown = True
            for linked in chain:
                held = self._refreshing.get(linked)
                if held is not None and held.result is None and held.error is None:
                    held.signed_out = True
                    continue
                self._refreshing[linked] = _Refresh(
                    error=_signed_out(), until=now + _REFRESH_SHARE_SECONDS, signed_out=True
                )
        return [linked for linked in chain if linked != refresh_token]

    async def _revoke_quietly(self, refresh_token: str) -> None:
        try:
            discovery = await self._discovery.get()
        except IdpError as error:
            self._report(error)
            return
        await revoke_refresh_token(self._http, discovery, self._client, refresh_token)

    async def _refreshed(self, stored: StoredSession, refresh_token: str) -> StoredSession:
        discovery = await self._discovery.get()
        tokens = await refresh_tokens(
            self._http,
            discovery,
            self._client,
            refresh_token=refresh_token,
            resource=self.config.resource,
        )
        claims = stored.claims
        profile: Profile | None = None
        if tokens.id_token:
            fresh = await self._verify(discovery, tokens.id_token)
            if fresh.get("sub") != stored.claims.get("sub"):
                raise IdpError("refresh_failed", "The refreshed ID token is for someone else.")
            claims = fresh
            profile = await self._profile_for(discovery, tokens.access_token, fresh.get("sub"))
        return self._stored_from(tokens, claims, stored, profile)

    async def _refreshed_elsewhere(
        self, jar: Mapping[str, str], stale: StoredSession
    ) -> Loaded | None:
        """After a refused refresh: the session as it's kept now, if another instance sharing
        the store refreshed it in the meantime.
        """
        latest = await self.backend.load(jar)
        if (
            latest is not None
            and latest.stored.refresh_token
            and latest.stored.refresh_token != stale.refresh_token
        ):
            return latest
        return None
