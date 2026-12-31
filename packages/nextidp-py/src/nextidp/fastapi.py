"""FastAPI: sign-in for an app, routes that need an access token, and the protected resource
metadata.

```python
idp = Idp(audience="https://api.example.com")
app = FastAPI(lifespan=idp.lifespan)
idp.install(app)


@app.get("/orders")
async def orders(
    token: Annotated[AccessToken, Security(idp.require_token, scopes=["orders:read"])],
): ...
```

An app that signs people in passes ``sign_in=True``: nextidp's routes are answered under
``base_path`` and each request's session is read, and refreshed when it's about to expire.

```python
idp = Idp(app_url="https://app.example.com")
idp.install(app, sign_in=True)


@app.get("/me")
async def me(session: Annotated[Session, Depends(idp.require_session)]): ...
```
"""

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from http import HTTPStatus
from typing import Annotated

from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer, SecurityScopes
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from nextidp import aio
from nextidp._access_token import AccessToken, token_refusal
from nextidp._config import RESOURCE_METADATA_PATH
from nextidp._session import Session
from nextidp._web import MAX_FORM_BYTES, WebRequest, WebResponse, plain
from nextidp._webhook import MAX_WEBHOOK_BYTES, WebhookEvent, refused, webhook_error_answer
from nextidp.errors import IdpError

__all__ = ["Idp", "SignInMiddleware", "TokenRefusedError", "WebhookRefusedError"]

logger = logging.getLogger("nextidp")
_bearer = HTTPBearer(auto_error=False, description="An access token from the auth server.")
_SESSION = "nextidp_session"


class TokenRefusedError(HTTPException):
    """A refused access token: 401 or 403, with its ``WWW-Authenticate`` challenge."""

    def __init__(self, error: IdpError) -> None:
        refusal = token_refusal(error)
        super().__init__(refusal.status, detail=error.message, headers=dict(refusal.headers))
        self.error = error
        self.body = dict(refusal.body)


async def _answer_refusal(_request: Request, exc: Exception) -> Response:
    if not isinstance(exc, TokenRefusedError):
        raise exc
    return JSONResponse(exc.body, status_code=exc.status_code, headers=exc.headers)


class WebhookRefusedError(HTTPException):
    """A refused webhook: RFC 8935's 400 with ``err``."""

    def __init__(self, error: IdpError) -> None:
        answer = webhook_error_answer(error)
        super().__init__(answer.status, detail=error.message, headers=dict(answer.headers))
        self.body = answer.body


async def _answer_webhook_refusal(_request: Request, exc: Exception) -> Response:
    if not isinstance(exc, WebhookRefusedError):
        raise exc
    return Response(exc.body, status_code=exc.status_code, headers=exc.headers)


async def _webhook_body(request: Request) -> bytes:
    """The body, read no further than the webhook limit."""
    if int(request.headers.get("content-length") or 0) > MAX_WEBHOOK_BYTES:
        raise WebhookRefusedError(refused("invalid_request", "The body is too large."))
    body = b""
    async for chunk in request.stream():
        body += chunk
        if len(body) > MAX_WEBHOOK_BYTES:
            raise WebhookRefusedError(refused("invalid_request", "The body is too large."))
    return body


def _header(scope: Scope, name: bytes) -> str | None:
    values = [value.decode("latin-1") for key, value in scope["headers"] if key == name]
    return "; ".join(values) if values else None


async def _read_body(receive: Receive) -> bytes | None:
    """The request's body, or None past the form limit."""
    body = b""
    while True:
        message = await receive()
        chunk: bytes = message.get("body", b"")
        body += chunk
        if len(body) > MAX_FORM_BYTES:
            return None
        if not message.get("more_body", False):
            return body


async def _send(send: Send, response: WebResponse) -> None:
    headers = [
        (name.lower().encode("latin-1"), value.encode("latin-1"))
        for name, value in response.headers
    ]
    headers.append((b"content-length", str(len(response.body)).encode()))
    await send({"type": "http.response.start", "status": response.status, "headers": headers})
    await send({"type": "http.response.body", "body": response.body})


class SignInMiddleware:
    """An ASGI middleware: answers nextidp's routes under ``base_path``, and for every other
    request reads the session, refreshing it when it's about to expire. The refreshed cookies
    go on the response and in the Cookie header the app sees.
    """

    def __init__(self, app: ASGIApp, idp: aio.Idp) -> None:
        self.app = app
        self.idp = idp

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        config = self.idp.config
        path: str = scope["path"]
        if path.startswith(f"{config.base_path}/"):
            await self._answer(scope, receive, send, config.app_url)
            return
        refreshed = await self.idp.refresh_if_needed(_header(scope, b"cookie"))
        scope.setdefault("state", {})[_SESSION] = refreshed.session
        if refreshed.cookie_header is not None:
            headers = [(key, value) for key, value in scope["headers"] if key != b"cookie"]
            headers.append((b"cookie", refreshed.cookie_header.encode("latin-1")))
            scope["headers"] = headers
        if not refreshed.set_cookies:
            await self.app(scope, receive, send)
            return
        set_cookies = [
            (b"set-cookie", cookie.encode("latin-1")) for cookie in refreshed.set_cookies
        ]

        async def send_with_cookies(message: Message) -> None:
            if message["type"] == "http.response.start":
                kept = [
                    (name, value)
                    for name, value in message.get("headers", [])
                    if name.lower() != b"cache-control"
                ]
                private = [(b"cache-control", b"private, no-store"), (b"vary", b"Cookie")]
                message = {**message, "headers": [*kept, *set_cookies, *private]}
            await send(message)

        await self.app(scope, receive, send_with_cookies)

    async def _answer(self, scope: Scope, receive: Receive, send: Send, app_url: str) -> None:
        body = b""
        if scope["method"] == "POST":
            read = await _read_body(receive)
            if read is None:
                await _send(send, plain(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, "Too large"))
                return
            body = read
        query = scope.get("query_string", b"").decode("latin-1")
        url = f"{app_url}{scope['path']}" + (f"?{query}" if query else "")
        headers = {
            key.decode("latin-1"): value.decode("latin-1") for key, value in scope["headers"]
        }
        headers["cookie"] = _header(scope, b"cookie") or ""
        response = await self.idp.handle(WebRequest(scope["method"], url, headers, body))
        await _send(send, response)


class Idp(aio.Idp):
    """``nextidp.aio.Idp`` with FastAPI's dependencies, lifespan and routes."""

    async def require_token(
        self,
        security_scopes: SecurityScopes,
        request: Request,
        _credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(_bearer)],
    ) -> AccessToken:
        """The request's access token, with every scope that ``Security(..., scopes=)`` asks
        for on the way to the route. A token that can't be checked right now is a 503.
        """
        try:
            return await self.verify_bearer(
                request.headers.get("authorization"), scopes=security_scopes.scopes
            )
        except IdpError as error:
            if error.is_token_error:
                raise TokenRefusedError(error) from error
            logger.warning("nextidp: %s: an access token couldn't be checked", error.code)
            raise HTTPException(
                HTTPStatus.SERVICE_UNAVAILABLE, detail="The access token can't be checked now."
            ) from error

    async def webhook_event(self, request: Request) -> WebhookEvent:
        """The webhook a route receives, checked: a refusal is RFC 8935's 400 (with
        ``install``), and keys that can't be fetched a 503, so the server sends it again.

        ```python
        @app.post("/identity-events", status_code=202)
        async def identity_events(event: Annotated[WebhookEvent, Depends(idp.webhook_event)]):
            ...
        ```
        """
        body = await _webhook_body(request)
        try:
            return await self.verify_webhook(body, content_type=request.headers.get("content-type"))
        except IdpError as error:
            if error.code == "invalid_webhook":
                raise WebhookRefusedError(error) from error
            if error.code != "discovery_failed":
                raise
            logger.warning("nextidp: %s: a webhook couldn't be checked", error.code)
            raise HTTPException(
                HTTPStatus.SERVICE_UNAVAILABLE, detail="The webhook can't be checked now."
            ) from error

    async def session(self, request: Request) -> Session | None:
        """The signed-in session, or None: as the middleware read it, or from the cookie."""
        state = request.scope.get("state") or {}
        if _SESSION in state:
            session: Session | None = state[_SESSION]
            return session
        return await self.get_session(request.headers.get("cookie"))

    async def require_session(self, request: Request) -> Session:
        """The signed-in session. A signed-out GET is sent to sign in, anything else is a 401."""
        session = await self.session(request)
        if session is not None:
            return session
        if request.method in {"GET", "HEAD"}:
            back = request.url.path + (f"?{request.url.query}" if request.url.query else "")
            location = self.sign_in_path(back)
            raise HTTPException(HTTPStatus.FOUND, headers={"Location": location})
        raise HTTPException(HTTPStatus.UNAUTHORIZED, detail="Sign in first.")

    @asynccontextmanager
    async def lifespan(self, _app: FastAPI) -> AsyncIterator[None]:
        """Close the HTTP client when the app stops. Pass it as ``FastAPI(lifespan=...)``."""
        try:
            yield
        finally:
            await self.aclose()

    def install(self, app: FastAPI, *, sign_in: bool = False) -> None:
        """Answer refused tokens with RFC 6750's JSON body and refused webhooks with RFC 8935's,
        and serve the metadata; with
        ``sign_in``, also nextidp's routes and each request's session (``SignInMiddleware``).
        """
        app.add_exception_handler(TokenRefusedError, _answer_refusal)
        app.add_exception_handler(WebhookRefusedError, _answer_webhook_refusal)
        app.include_router(self.metadata_router())
        if sign_in:
            app.add_middleware(SignInMiddleware, idp=self)

    def metadata_router(self) -> APIRouter:
        """The protected resource metadata (RFC 9728), at its well-known path."""
        router = APIRouter()

        async def metadata(request: Request) -> Response:
            try:
                answer = self.resource_metadata_answer(request.method, request.url.path)
            except IdpError as error:
                logger.warning("nextidp: %s: no protected resource metadata", error.code)
                answer = None
            if answer is None:
                return JSONResponse({"detail": "Not Found"}, status_code=HTTPStatus.NOT_FOUND)
            return Response(answer.body, status_code=answer.status, headers=dict(answer.headers))

        router.add_api_route(
            RESOURCE_METADATA_PATH + "{path:path}",
            metadata,
            methods=["GET", "HEAD", "OPTIONS"],
            include_in_schema=False,
        )
        return router
