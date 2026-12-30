"""Flask: sign-in for an app, views that need an access token, and the protected resource
metadata.

```python
app = Flask(__name__)
Idp(app, audience="https://api.example.com")


@app.get("/orders")
@require_token(scopes=["orders:read"])
def orders():
    return list_orders(current_token().subject)
```

An app that signs people in passes ``sign_in=True``: nextidp's routes are answered under
``base_path``, and each request's session is read, and refreshed when it's about to expire.

```python
Idp(app, app_url="https://app.example.com", sign_in=True)


@app.get("/me")
@require_session
def me():
    return {"name": current_session().user.name}
```
"""

from __future__ import annotations

import functools
import logging
from http import HTTPStatus
from typing import TYPE_CHECKING, Any, ParamSpec, TypeVar, Unpack, overload

from flask import Flask, Response, abort, current_app, g, jsonify, request

import nextidp
from nextidp._access_token import AccessToken, token_refusal
from nextidp._config import RESOURCE_METADATA_PATH, IdpOptions
from nextidp._web import MAX_FORM_BYTES, WebRequest
from nextidp._webhook import MAX_WEBHOOK_BYTES, WebhookEvent, refused, webhook_error_answer
from nextidp.errors import IdpError

if TYPE_CHECKING:
    from collections.abc import Callable, Sequence

    import httpx

    from nextidp._session import Session
    from nextidp._sync.store import SessionStore

__all__ = [
    "Idp",
    "current_session",
    "current_token",
    "current_webhook",
    "require_session",
    "require_token",
    "require_webhook",
]

P = ParamSpec("P")
R = TypeVar("R")

logger = logging.getLogger("nextidp")
_EXTENSION = "nextidp"
_G_NAME = "nextidp_token"
_G_WEBHOOK = "nextidp_webhook"
_G_SESSION = "nextidp_session"
_G_COOKIES = "nextidp_set_cookies"


class Idp(nextidp.Idp):
    """``nextidp.Idp`` as a Flask extension: ``Idp(app, ...)`` or ``idp.init_app(app)``."""

    def __init__(
        self,
        app: Flask | None = None,
        *,
        sign_in: bool = False,
        http_client: httpx.Client | None = None,
        store: SessionStore | None = None,
        **options: Unpack[IdpOptions],
    ) -> None:
        super().__init__(http_client=http_client, store=store, **options)
        if app is not None:
            self.init_app(app, sign_in=sign_in)

    def init_app(self, app: Flask, *, sign_in: bool = False) -> None:
        """Register the extension and the protected resource metadata's route; with
        ``sign_in``, also nextidp's routes and each request's session.
        """
        app.extensions[_EXTENSION] = self
        if sign_in:
            app.before_request(self._before_request)
            app.after_request(self._after_request)
        rules: list[tuple[str, dict[str, str] | None]] = [
            (RESOURCE_METADATA_PATH, {"path": ""}),
            (f"{RESOURCE_METADATA_PATH}/<path:path>", None),
        ]
        for rule, defaults in rules:
            app.add_url_rule(
                rule,
                endpoint="nextidp_resource_metadata",
                view_func=self._metadata,
                defaults=defaults,
                methods=["GET", "HEAD", "OPTIONS"],
                provide_automatic_options=False,
            )

    def _metadata(self, path: str) -> Response:  # noqa: ARG002
        try:
            answer = self.resource_metadata_answer(request.method, request.path)
        except IdpError as error:
            logger.warning("nextidp: %s: no protected resource metadata", error.code)
            answer = None
        if answer is None:
            abort(HTTPStatus.NOT_FOUND)
        return Response(answer.body, status=answer.status, headers=dict(answer.headers))

    def _before_request(self) -> Response | None:
        config = self.config
        if request.path.startswith(f"{config.base_path}/"):
            return self._answer(config.app_url)
        refreshed = self.refresh_if_needed(request.headers.get("Cookie"))
        setattr(g, _G_SESSION, refreshed.session)
        setattr(g, _G_COOKIES, refreshed.set_cookies)
        return None

    def _after_request(self, response: Response) -> Response:
        cookies = g.get(_G_COOKIES, [])
        for cookie in cookies:
            response.headers.add("Set-Cookie", cookie)
        if cookies:
            response.headers["Cache-Control"] = "private, no-store"
            response.vary.add("Cookie")
        return response

    def _answer(self, app_url: str) -> Response:
        if (request.content_length or 0) > MAX_FORM_BYTES:
            return Response("Too large", status=HTTPStatus.REQUEST_ENTITY_TOO_LARGE)
        body = request.get_data(cache=False) if request.method == "POST" else b""
        query = request.query_string.decode("latin-1")
        url = f"{app_url}{request.path}" + (f"?{query}" if query else "")
        answer = self.handle(WebRequest(request.method, url, dict(request.headers), body))
        response = Response(answer.body, status=answer.status)
        for name, value in answer.headers:
            response.headers.add(name, value)
        return response


def _extension() -> Idp:
    idp = current_app.extensions.get(_EXTENSION)
    if not isinstance(idp, Idp):
        message = "nextidp isn't set up for this app: call Idp(app) or idp.init_app(app)."
        raise RuntimeError(message)  # noqa: TRY004
    return idp


def _refused(error: IdpError) -> Response:
    refusal = token_refusal(error)
    response = jsonify(dict(refusal.body))
    response.status_code = refusal.status
    response.headers.update(refusal.headers)
    return response


def _checked(scopes: Sequence[str]) -> Response | None:
    try:
        token = _extension().verify_bearer(request.headers.get("Authorization"), scopes=scopes)
    except IdpError as error:
        if error.is_token_error:
            return _refused(error)
        logger.warning("nextidp: %s: an access token couldn't be checked", error.code)
        response = jsonify({"error": "temporarily_unavailable"})
        response.status_code = HTTPStatus.SERVICE_UNAVAILABLE
        return response
    setattr(g, _G_NAME, token)
    return None


@overload
def require_token(view: Callable[P, R], /) -> Callable[P, R | Response]:
    """``@require_token``: any valid access token."""


@overload
def require_token(
    *, scopes: Sequence[str] = ()
) -> Callable[[Callable[P, R]], Callable[P, R | Response]]:
    """``@require_token(scopes=[...])``: a valid access token with every one of ``scopes``."""


def require_token(view: Callable[P, R] | None = None, /, *, scopes: Sequence[str] = ()) -> Any:
    """Refuse a request without an access token that has every one of ``scopes``: 401 or 403
    with the ``WWW-Authenticate`` challenge, or 503 when it can't be checked right now.
    """

    def decorate(view: Callable[P, R]) -> Callable[P, R | Response]:
        @functools.wraps(view)
        def guarded(*args: P.args, **kwargs: P.kwargs) -> R | Response:
            refused = _checked(scopes)
            return refused if refused is not None else view(*args, **kwargs)

        return guarded

    return decorate(view) if view is not None else decorate


def _webhook_answer(error: IdpError) -> Response:
    answer = webhook_error_answer(error)
    return Response(answer.body, status=answer.status, headers=list(answer.headers))


def _received_webhook() -> WebhookEvent | Response:
    if (request.content_length or 0) > MAX_WEBHOOK_BYTES:
        return _webhook_answer(refused("invalid_request", "The body is too large."))
    body = request.stream.read(MAX_WEBHOOK_BYTES + 1)
    if len(body) > MAX_WEBHOOK_BYTES:
        return _webhook_answer(refused("invalid_request", "The body is too large."))
    try:
        return _extension().verify_webhook(body, content_type=request.headers.get("Content-Type"))
    except IdpError as error:
        if error.code not in {"invalid_webhook", "discovery_failed"}:
            raise
        if error.code == "discovery_failed":
            logger.warning("nextidp: %s: a webhook couldn't be checked", error.code)
        return _webhook_answer(error)


def require_webhook(view: Callable[P, R | None], /) -> Callable[P, R | Response]:
    """Take a webhook (a Security Event Token, RFC 8935) for ``current_webhook()``: a refusal is
    RFC 8935's 400 with ``err``, and keys that can't be fetched 503, so the server sends it
    again. A view that returns nothing answers 202.

    ```python
    @app.post("/identity-events")
    @require_webhook
    def identity_events():
        event = current_webhook()
    ```
    """

    @functools.wraps(view)
    def guarded(*args: P.args, **kwargs: P.kwargs) -> R | Response:
        received = _received_webhook()
        if isinstance(received, Response):
            return received
        setattr(g, _G_WEBHOOK, received)
        result = view(*args, **kwargs)
        return Response(status=HTTPStatus.ACCEPTED) if result is None else result

    return guarded


def current_webhook() -> WebhookEvent:
    """The webhook ``require_webhook`` took for this request."""
    event = g.get(_G_WEBHOOK)
    if not isinstance(event, WebhookEvent):
        message = "current_webhook() works only in a view under @require_webhook."
        raise RuntimeError(message)  # noqa: TRY004
    return event


def current_token() -> AccessToken:
    """The access token of the request ``require_token`` let through."""
    token = g.get(_G_NAME)
    if not isinstance(token, AccessToken):
        message = "current_token() works only in a view under @require_token."
        raise RuntimeError(message)  # noqa: TRY004
    return token


def current_session() -> Session | None:
    """The signed-in session of this request, or None. Needs ``Idp(app, sign_in=True)``."""
    if _G_SESSION not in g:
        message = "current_session() needs sign-in: Idp(app, sign_in=True)."
        raise RuntimeError(message)
    session: Session | None = g.get(_G_SESSION)
    return session


def require_session(view: Callable[P, R]) -> Callable[P, R | Response]:
    """Let a signed-in request through. A signed-out GET is sent to sign in, anything else is
    a 401.
    """

    @functools.wraps(view)
    def guarded(*args: P.args, **kwargs: P.kwargs) -> R | Response:
        if current_session() is not None:
            return view(*args, **kwargs)
        if request.method in {"GET", "HEAD"}:
            query = request.query_string.decode("latin-1")
            back = request.path + (f"?{query}" if query else "")
            response = Response(status=HTTPStatus.FOUND)
            response.headers["Location"] = _extension().sign_in_path(back)
            return response
        response = jsonify({"error": "sign_in_required"})
        response.status_code = HTTPStatus.UNAUTHORIZED
        return response

    return guarded
