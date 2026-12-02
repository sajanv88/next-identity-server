"""FastAPI: routes that need an access token, and the protected resource metadata.

```python
idp = Idp(audience="https://api.example.com")
app = FastAPI(lifespan=idp.lifespan)
idp.install(app)


@app.get("/orders")
async def orders(
    token: Annotated[AccessToken, Security(idp.require_token, scopes=["orders:read"])],
): ...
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

from nextidp import aio
from nextidp._access_token import AccessToken, token_refusal
from nextidp._config import RESOURCE_METADATA_PATH
from nextidp.errors import IdpError

__all__ = ["Idp", "TokenRefusedError"]

logger = logging.getLogger("nextidp")
_bearer = HTTPBearer(auto_error=False, description="An access token from the auth server.")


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


class Idp(aio.Idp):
    """``nextidp.aio.Idp`` with FastAPI's dependency, lifespan and routes."""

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

    @asynccontextmanager
    async def lifespan(self, _app: FastAPI) -> AsyncIterator[None]:
        """Close the HTTP client when the app stops. Pass it as ``FastAPI(lifespan=...)``."""
        try:
            yield
        finally:
            await self.aclose()

    def install(self, app: FastAPI) -> None:
        """Answer refused tokens with RFC 6750's JSON body, and serve the metadata."""
        app.add_exception_handler(TokenRefusedError, _answer_refusal)
        app.include_router(self.metadata_router())

    def metadata_router(self) -> APIRouter:
        """The protected resource metadata (RFC 9728), at its well-known path."""
        router = APIRouter()

        async def metadata(request: Request) -> Response:
            answer = self.resource_metadata_answer(request.method, request.url.path)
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
