"""Flask: views that need an access token, and the protected resource metadata.

```python
app = Flask(__name__)
Idp(app, audience="https://api.example.com")


@app.get("/orders")
@require_token(scopes=["orders:read"])
def orders():
    return list_orders(current_token().subject)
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
from nextidp.errors import IdpError

if TYPE_CHECKING:
    from collections.abc import Callable, Sequence

    import httpx

__all__ = ["Idp", "current_token", "require_token"]

P = ParamSpec("P")
R = TypeVar("R")

logger = logging.getLogger("nextidp")
_EXTENSION = "nextidp"
_G_NAME = "nextidp_token"


class Idp(nextidp.Idp):
    """``nextidp.Idp`` as a Flask extension: ``Idp(app, ...)`` or ``idp.init_app(app)``."""

    def __init__(
        self,
        app: Flask | None = None,
        *,
        http_client: httpx.Client | None = None,
        **options: Unpack[IdpOptions],
    ) -> None:
        super().__init__(http_client=http_client, **options)
        if app is not None:
            self.init_app(app)

    def init_app(self, app: Flask) -> None:
        """Register the extension, and the protected resource metadata's route."""
        app.extensions[_EXTENSION] = self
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
        answer = self.resource_metadata_answer(request.method, request.path)
        if answer is None:
            abort(HTTPStatus.NOT_FOUND)
        return Response(answer.body, status=answer.status, headers=dict(answer.headers))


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


def current_token() -> AccessToken:
    """The access token of the request ``require_token`` let through."""
    token = g.get(_G_NAME)
    if not isinstance(token, AccessToken):
        message = "current_token() works only in a view under @require_token."
        raise RuntimeError(message)  # noqa: TRY004
    return token
