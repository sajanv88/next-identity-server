"""A small auth server for the tests, behind respx: discovery, keys, the token endpoint
(authorization code with PKCE S256, refresh with rotation, client credentials, token exchange),
introspection, revocation, userinfo and pushed authorization requests (RFC 9126).

``issue_code`` hands out a code for an authorize URL (or its request_uri), as the auth server
would after sign-in.

``access_token`` mints a JWT access token as Next-Identity Server does for a ``resource``
(typ at+jwt, aud, client_id, azp, scope, jti); ``opaque_token`` registers one for the
introspection endpoint, which answers API_CLIENT_ID with API_CLIENT_SECRET only. The same client
gets service tokens; the scope ``forbidden`` and any resource with ``forbidden`` in it are refused.
"""

from __future__ import annotations

import base64
import hashlib
import secrets
import time
from functools import cache
from typing import TYPE_CHECKING
from urllib.parse import parse_qs, urlsplit

import anyio
import httpx
from joserfc import jwt
from joserfc.jwk import OKPKey, RSAKey

from nextidp import _clock
from nextidp._cookies import parse_cookies
from nextidp._web import WebRequest, WebResponse

if TYPE_CHECKING:
    import respx

ISSUER = "https://auth.example.test"
CLIENT_ID = "client-123"
CLIENT_SECRET = "client-secret"
APP_URL = "https://app.example.test"
SECRET = "a test secret that is at least thirty-two characters long"
API_URL = "https://api.example.test"
API_CLIENT_ID = "api-client"
API_CLIENT_SECRET = "api-client-secret"
EXCHANGE_GRANT = "urn:ietf:params:oauth:grant-type:token-exchange"
ACCESS_TOKEN_TYPE = "urn:ietf:params:oauth:token-type:access_token"

_BASIC = "Basic " + base64.b64encode(f"{API_CLIENT_ID}:{API_CLIENT_SECRET}".encode()).decode()
APP_BASIC = "Basic " + base64.b64encode(f"{CLIENT_ID}:{CLIENT_SECRET}".encode()).decode()


@cache
def _key(name: str) -> RSAKey:  # noqa: ARG001
    return RSAKey.generate_key(2048, parameters={"kid": "k1", "alg": "RS256", "use": "sig"})


@cache
def _ed25519_key() -> OKPKey:
    return OKPKey.generate_key("Ed25519", parameters={"kid": "e1", "alg": "Ed25519", "use": "sig"})


def _random() -> str:
    return secrets.token_urlsafe(16)


def form_of(request: httpx.Request) -> dict[str, str]:
    return {name: values[0] for name, values in parse_qs(request.content.decode()).items()}


class FakeIssuer:
    def __init__(self, router: respx.Router) -> None:
        self.router = router
        self.signing_key = _key("real")
        self.other_key = _key("other")
        self.ed25519_key = _ed25519_key()
        self.opaque: dict[str, dict[str, object]] = {}
        self.token_lifetime = 600
        self.service_token_lifetime: int | None = 600
        self.token_failure: tuple[int, str] | None = None
        self.discovery_status = 200
        self.offers = {"userinfo": True, "end_session": True, "par": True, "revocation": True}
        self.refresh_id_token_sub: str | None = None
        self.forge_id_tokens = False
        self.extra_claims: dict[str, object] = {}
        self.profile_in_id_token = True
        self.userinfo_answer: dict[str, object] | None = None
        self.userinfo_status = 200
        self.par_failure: tuple[int, str] | None = None
        self.codes: dict[str, dict[str, str]] = {}
        self.refresh_tokens: dict[str, str] = {}
        self.pushed: dict[str, dict[str, str]] = {}
        self.routes = {
            "discovery": router.get(f"{ISSUER}/.well-known/openid-configuration").mock(
                side_effect=self._discovery
            ),
            "jwks": router.get(f"{ISSUER}/jwks").mock(side_effect=self._jwks),
            "token": router.post(f"{ISSUER}/token").mock(side_effect=self._token),
            "introspect": router.post(f"{ISSUER}/introspect").mock(side_effect=self._introspect),
            "par": router.post(f"{ISSUER}/par").mock(side_effect=self._par),
            "revoke": router.post(f"{ISSUER}/revoke").mock(side_effect=self._revoke),
            "userinfo": router.get(f"{ISSUER}/userinfo").mock(side_effect=self._userinfo),
        }

    def calls(self, route: str) -> list[httpx.Request]:
        return [call.request for call in self.routes[route].calls]

    def access_token(
        self,
        claims: dict[str, object] | None = None,
        *,
        typ: str | None = "at+jwt",
        forge: bool = False,
        expires_in: int = 600,
        aud: str | list[str] | None = None,
        alg: str = "RS256",
    ) -> str:
        now = int(_clock.now())
        header: dict[str, object] = {"alg": alg, "kid": "e1" if alg == "Ed25519" else "k1"}
        if typ is not None:
            header["typ"] = typ
        payload: dict[str, object] = {
            "iss": ISSUER,
            "aud": aud if aud is not None else [API_URL, f"{ISSUER}/api/auth/oauth2/userinfo"],
            "sub": "user-1",
            "client_id": CLIENT_ID,
            "azp": CLIENT_ID,
            "scope": "openid orders:read",
            "jti": _random(),
            "iat": now,
            "exp": now + expires_in,
            **(claims or {}),
        }
        if alg == "Ed25519":
            return jwt.encode(header, payload, self.ed25519_key, algorithms=[alg])
        key = self.other_key if forge else self.signing_key
        return jwt.encode(header, payload, key, algorithms=[alg])

    def opaque_token(self, **claims: object) -> str:
        token = _random()
        self.opaque[token] = {
            "scope": "orders:read",
            "client_id": CLIENT_ID,
            "sub": "user-1",
            "exp": int(_clock.now()) + 600,
            **claims,
        }
        return token

    def discovery_document(self) -> dict[str, object]:
        document: dict[str, object] = {
            "issuer": ISSUER,
            "authorization_endpoint": f"{ISSUER}/authorize",
            "token_endpoint": f"{ISSUER}/token",
            "jwks_uri": f"{ISSUER}/jwks",
            "introspection_endpoint": f"{ISSUER}/introspect",
            "id_token_signing_alg_values_supported": ["RS256"],
        }
        optional = {
            "userinfo": ("userinfo_endpoint", f"{ISSUER}/userinfo"),
            "end_session": ("end_session_endpoint", f"{ISSUER}/end-session"),
            "par": ("pushed_authorization_request_endpoint", f"{ISSUER}/par"),
            "revocation": ("revocation_endpoint", f"{ISSUER}/revoke"),
        }
        for offer, (name, url) in optional.items():
            if self.offers[offer]:
                document[name] = url
        return document

    def id_token(self, claims: dict[str, object]) -> str:
        now = int(_clock.now())
        payload = {
            **self.extra_claims,
            "iss": ISSUER,
            "aud": CLIENT_ID,
            "iat": now,
            "exp": now + 600,
            **claims,
        }
        key = self.other_key if self.forge_id_tokens else self.signing_key
        return jwt.encode({"alg": "RS256", "kid": "k1"}, payload, key, algorithms=["RS256"])

    def logout_token(
        self,
        claims: dict[str, object | None] | None = None,
        *,
        typ: str | None = "logout+jwt",
        forge: bool = False,
    ) -> str:
        """A back-channel logout token, as the auth server sends one; ``None`` drops a claim."""
        now = int(_clock.now())
        payload: dict[str, object | None] = {
            "iss": ISSUER,
            "aud": CLIENT_ID,
            "iat": now,
            "exp": now + 120,
            "jti": _random(),
            "sub": "user-1",
            "sid": "idp-session-1",
            "events": {"http://schemas.openid.net/event/backchannel-logout": {}},
            **(claims or {}),
        }
        header: dict[str, object] = {"alg": "RS256", "kid": "k1"}
        if typ is not None:
            header["typ"] = typ
        kept = {name: value for name, value in payload.items() if value is not None}
        key = self.other_key if forge else self.signing_key
        return jwt.encode(header, kept, key, algorithms=["RS256"], default_type=None)

    def issue_code(self, authorize_url: str, sub: str = "user-1", nonce: str | None = None) -> str:
        """A code for the sign-in an authorize URL started, as the auth server would issue it."""
        params = {
            name: values[0] for name, values in parse_qs(urlsplit(authorize_url).query).items()
        }
        request_uri = params.get("request_uri")
        if request_uri:
            found = self.pushed.pop(request_uri, None)
            if found is None or found.get("client_id") != params.get("client_id"):
                message = "Unknown or used request_uri."
                raise ValueError(message)
            params = found
        code = _random()
        self.codes[code] = {
            "challenge": params.get("code_challenge", ""),
            "nonce": nonce if nonce is not None else params.get("nonce", ""),
            "redirect_uri": params.get("redirect_uri", ""),
            "sub": sub,
        }
        return code

    def _tokens(self, sub: str, nonce: str | None = None) -> dict[str, object]:
        refresh_token = _random()
        self.refresh_tokens[refresh_token] = sub
        claims: dict[str, object] = {"sub": sub}
        if self.profile_in_id_token:
            claims |= {"email": f"{sub}@example.test", "name": "Pat"}
        if nonce:
            claims["nonce"] = nonce
        return {
            "access_token": _random(),
            "token_type": "Bearer",
            "expires_in": self.token_lifetime,
            "refresh_token": refresh_token,
            "scope": "openid profile email offline_access",
            "id_token": self.id_token(claims),
        }

    def _code_grant(self, form: dict[str, str]) -> httpx.Response:
        code = self.codes.pop(form.get("code", ""), None)
        verifier = form.get("code_verifier", "")
        digest = hashlib.sha256(verifier.encode()).digest()
        challenge = base64.urlsafe_b64encode(digest).decode().rstrip("=")
        if (
            code is None
            or code["challenge"] != challenge
            or code["redirect_uri"] != form.get("redirect_uri")
        ):
            return httpx.Response(400, json={"error": "invalid_grant"})
        return httpx.Response(200, json=self._tokens(code["sub"], code["nonce"]))

    def _refresh_grant(self, form: dict[str, str]) -> httpx.Response:
        sub = self.refresh_tokens.pop(form.get("refresh_token", ""), None)
        if sub is None:
            return httpx.Response(400, json={"error": "invalid_grant"})
        fresh = self._tokens(sub)
        fresh.pop("id_token")
        if self.refresh_id_token_sub:
            fresh["id_token"] = self.id_token({"sub": self.refresh_id_token_sub})
        return httpx.Response(200, json=fresh)

    def _par(self, request: httpx.Request) -> httpx.Response:
        if self.par_failure:
            status, error = self.par_failure
            return httpx.Response(status, json={"error": error})
        form = form_of(request)
        basic = request.headers.get("authorization", "").startswith("Basic ")
        if not basic and form.get("client_id") != CLIENT_ID:
            return httpx.Response(401, json={"error": "invalid_client"})
        if "request_uri" in form:
            return httpx.Response(400, json={"error": "invalid_request"})
        request_uri = f"urn:ietf:params:oauth:request_uri:{_random()}"
        self.pushed[request_uri] = {**form, "client_id": CLIENT_ID}
        return httpx.Response(201, json={"request_uri": request_uri, "expires_in": 60})

    def _revoke(self, request: httpx.Request) -> httpx.Response:
        self.refresh_tokens.pop(form_of(request).get("token", ""), None)
        return httpx.Response(200)

    def _userinfo(self, request: httpx.Request) -> httpx.Response:
        if not request.headers.get("authorization", "").startswith("Bearer "):
            return httpx.Response(401, json={"error": "invalid_token"})
        answer = self.userinfo_answer or {"sub": "user-1", "email": "user-1@example.test"}
        return httpx.Response(self.userinfo_status, json=answer)

    def _discovery(self, request: httpx.Request) -> httpx.Response:  # noqa: ARG002
        if self.discovery_status != 200:
            return httpx.Response(self.discovery_status)
        return httpx.Response(200, json=self.discovery_document())

    def _jwks(self, request: httpx.Request) -> httpx.Response:  # noqa: ARG002
        keys = [self.signing_key.as_dict(private=False), self.ed25519_key.as_dict(private=False)]
        return httpx.Response(200, json={"keys": keys})

    def slow_token_endpoint(self, seconds: float, *, threads: bool = False) -> None:
        """Make the token endpoint take a while, so calls at the same time overlap."""
        if threads:

            def slow(request: httpx.Request) -> httpx.Response:
                time.sleep(seconds)
                return self._token(request)

            self.routes["token"].side_effect = slow
            return

        async def slow_async(request: httpx.Request) -> httpx.Response:
            await anyio.sleep(seconds)
            return self._token(request)

        self.routes["token"].side_effect = slow_async

    def _token(self, request: httpx.Request) -> httpx.Response:  # noqa: PLR0911
        if self.token_failure:
            status, error = self.token_failure
            return httpx.Response(status, json={"error": error})
        form = form_of(request)
        if form.get("grant_type") == "authorization_code":
            return self._code_grant(form)
        if form.get("grant_type") == "refresh_token":
            return self._refresh_grant(form)
        if request.headers.get("authorization") != _BASIC:
            return httpx.Response(401, json={"error": "invalid_client"})
        form = form_of(request)
        grant = form.get("grant_type")
        if grant == "client_credentials":
            scope = form.get("scope", "")
            if "forbidden" in scope.split():
                return httpx.Response(400, json={"error": "invalid_scope"})
            body: dict[str, object] = {"access_token": _random(), "token_type": "Bearer"}
            if self.service_token_lifetime is not None:
                body["expires_in"] = self.service_token_lifetime
            if scope:
                body["scope"] = scope
            return httpx.Response(200, json=body)
        if grant == EXCHANGE_GRANT:
            if not form.get("subject_token") or form.get("subject_token_type") != ACCESS_TOKEN_TYPE:
                return httpx.Response(400, json={"error": "invalid_request"})
            if "forbidden" in form.get("resource", ""):
                return httpx.Response(400, json={"error": "invalid_target"})
            return httpx.Response(
                200,
                json={
                    "access_token": _random(),
                    "issued_token_type": ACCESS_TOKEN_TYPE,
                    "token_type": "Bearer",
                    "expires_in": self.token_lifetime,
                    "scope": form.get("scope", "orders:read"),
                },
            )
        return httpx.Response(400, json={"error": "unsupported_grant_type"})

    def _introspect(self, request: httpx.Request) -> httpx.Response:
        if request.headers.get("authorization") != _BASIC:
            return httpx.Response(401, json={"error": "invalid_client"})
        claims = self.opaque.get(form_of(request).get("token", ""))
        if claims is None:
            return httpx.Response(200, json={"active": False})
        return httpx.Response(200, json={"active": True, "iss": ISSUER, **claims})


class Browser:
    """A browser's cookie jar, enough for the tests: Set-Cookie in, Cookie header out."""

    def __init__(self) -> None:
        self.cookies: dict[str, str] = {}

    def take(self, response: WebResponse) -> WebResponse:
        for line in response.set_cookies:
            pair = line.split(";", 1)[0]
            name, _, value = pair.partition("=")
            if "Max-Age=0" in line:
                self.cookies.pop(name, None)
            else:
                self.cookies[name] = value
        return response

    @property
    def header(self) -> str:
        return "; ".join(f"{name}={value}" for name, value in self.cookies.items())

    def get(self, url: str) -> WebRequest:
        return WebRequest("GET", url, {"cookie": self.header})

    def post(
        self, url: str, fields: dict[str, str] | None = None, origin: str = APP_URL
    ) -> WebRequest:
        body = "&".join(f"{name}={value}" for name, value in (fields or {}).items()).encode()
        headers = {
            "cookie": self.header,
            "origin": origin,
            "content-type": "application/x-www-form-urlencoded",
        }
        return WebRequest("POST", url, headers, body)


def location(response: WebResponse) -> str:
    return next(value for name, value in response.headers if name.lower() == "location")


def jar_of(header: str) -> dict[str, str]:
    return parse_cookies(header)
