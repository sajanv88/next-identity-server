"""A FastAPI app that signs people in through nextidp for Python (packages/nextidp-py), with
its sessions in a store. The E2E suite plays it in features/09-python.feature.
"""

import os
from html import escape
from typing import Annotated

from fastapi import Depends, FastAPI
from fastapi.responses import HTMLResponse
from nextidp import Session
from nextidp.aio import MemoryStore
from nextidp.fastapi import Idp

APP_URL = os.environ.get("EXAMPLE_PY_URL", "http://py.localtest.me:3005").rstrip("/")

idp = Idp(
    issuer=os.environ.get("EXAMPLE_AUTH_SERVER_URL", "http://auth.localtest.me:3000"),
    client_id=os.environ.get("EXAMPLE_PY_CLIENT_ID", ""),
    client_secret=os.environ.get("EXAMPLE_PY_CLIENT_SECRET", ""),
    app_url=APP_URL,
    secret=os.environ.get("EXAMPLE_SESSION_SECRET", ""),
    userinfo=True,
    allow_http=True,
    store=MemoryStore(),
    env={},
)
app = FastAPI(lifespan=idp.lifespan)
idp.install(app, sign_in=True)


def page(title: str, body: str) -> HTMLResponse:
    return HTMLResponse(
        f"<!doctype html><html lang='en'><head><meta charset='utf-8'><title>{escape(title)}"
        f"</title></head><body><main><h1>{escape(title)}</h1>{body}</main></body></html>"
    )


@app.get("/api/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/")
async def home(session: Annotated[Session | None, Depends(idp.session)]) -> HTMLResponse:
    if session is None:
        link = escape(idp.sign_in_path("/me"))
        return page("Example Python app", f"<p><a href='{link}'>Sign in</a></p>")
    return page("Example Python app", f"<p>Signed in as {escape(session.user.email or '')}</p>")


@app.get("/me")
async def me(session: Annotated[Session, Depends(idp.require_session)]) -> HTMLResponse:
    email = escape(session.user.email or "")
    verified = "verified" if session.user.email_verified else "not verified"
    return page(
        "Who you are",
        f"<p>Signed in as <strong>{email}</strong> ({verified})</p>"
        "<form method='post' action='/auth/logout'>"
        "<button type='submit'>Sign out of this app</button>"
        "<button type='submit' name='signOutOfIdp' value='true'>"
        "Sign out of the auth server too</button></form>",
    )
