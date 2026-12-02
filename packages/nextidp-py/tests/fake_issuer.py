"""A small auth server for the tests, behind respx: discovery, keys, the token endpoint
(client credentials and token exchange) and introspection.

``access_token`` mints a JWT access token as Next-Identity Server does for a ``resource``
(typ at+jwt, aud, client_id, azp, scope, jti); ``opaque_token`` registers one for the
introspection endpoint, which answers API_CLIENT_ID with API_CLIENT_SECRET only. The same client
gets service tokens; the scope ``forbidden`` and any resource with ``forbidden`` in it are refused.
"""

from __future__ import annotations

import base64
import secrets
import time
from functools import cache
from typing import TYPE_CHECKING
from urllib.parse import parse_qs

import anyio
import httpx
from joserfc import jwt
from joserfc.jwk import OKPKey, RSAKey

from nextidp import _clock

if TYPE_CHECKING:
    import respx

ISSUER = "https://auth.example.test"
CLIENT_ID = "client-123"
API_URL = "https://api.example.test"
API_CLIENT_ID = "api-client"
API_CLIENT_SECRET = "api-client-secret"
EXCHANGE_GRANT = "urn:ietf:params:oauth:grant-type:token-exchange"
ACCESS_TOKEN_TYPE = "urn:ietf:params:oauth:token-type:access_token"

_BASIC = "Basic " + base64.b64encode(f"{API_CLIENT_ID}:{API_CLIENT_SECRET}".encode()).decode()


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
        self.routes = {
            "discovery": router.get(f"{ISSUER}/.well-known/openid-configuration").mock(
                side_effect=self._discovery
            ),
            "jwks": router.get(f"{ISSUER}/jwks").mock(side_effect=self._jwks),
            "token": router.post(f"{ISSUER}/token").mock(side_effect=self._token),
            "introspect": router.post(f"{ISSUER}/introspect").mock(side_effect=self._introspect),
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
        return {
            "issuer": ISSUER,
            "authorization_endpoint": f"{ISSUER}/authorize",
            "token_endpoint": f"{ISSUER}/token",
            "jwks_uri": f"{ISSUER}/jwks",
            "introspection_endpoint": f"{ISSUER}/introspect",
            "id_token_signing_alg_values_supported": ["RS256"],
        }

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
