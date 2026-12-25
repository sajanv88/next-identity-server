from __future__ import annotations

import re
import unicodedata
from typing import TYPE_CHECKING
from urllib.parse import quote, urljoin, urlsplit

if TYPE_CHECKING:
    from collections.abc import Sequence

_PLACEHOLDER = "http://nextidp.invalid"
_CONTROL = re.compile(r"[\x00-\x1f\x7f]")
_PROMPTS = frozenset({"login", "consent", "select_account", "create"})


def safe_path(value: object) -> str | None:
    """A path of this app, or None.

    Where a sign-in returns to comes from the browser, so anything that could lead to another
    site is refused: ``//evil.example``, ``/\\evil.example``, ``https://...``, ``javascript:...``
    and control characters.
    """
    if not isinstance(value, str) or not value.startswith("/"):
        return None
    if value.startswith("//") or "\\" in value or _CONTROL.search(value):
        return None
    url = urlsplit(urljoin(_PLACEHOLDER, value))
    if f"{url.scheme}://{url.netloc}" != _PLACEHOLDER:
        return None
    path = quote(url.path, safe="/%:@!$&'()*+,;=-._~")
    # Checked again once normalised: ``/.//host`` and ``/a/..//host`` become ``//host`` here.
    if path.startswith("//"):
        return None
    query = f"?{url.query}" if url.query else ""
    fragment = f"#{url.fragment}" if url.fragment else ""
    return f"{path}{query}{fragment}"


_LOGIN_HINT_MAX = 254
"""The longest an email address may be (RFC 5321)."""


def login_hint_from(value: str | None) -> str | None:
    """``login_hint`` as an app may pass it on: one line, no longer than an email address."""
    hint = (value or "").strip()
    if not hint or len(hint) > _LOGIN_HINT_MAX:
        return None
    return None if any(unicodedata.category(c) == "Cc" for c in hint) else hint


_UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.IGNORECASE)


def organization_from(value: str | None) -> str | None:
    """``organization``: a UUID, as Next-Identity Server keeps organizations; else None."""
    organization = (value or "").strip()
    return organization.lower() if _UUID.fullmatch(organization) else None


_UI_LOCALES_MAX = 10
_LANGUAGE_TAG_MAX = 35
_LANGUAGE_TAG = re.compile(r"[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*", re.ASCII)


def ui_locales_from(value: str | Sequence[str] | None) -> str | None:
    """``ui_locales``: up to 10 tags shaped like ``nl`` or ``nl-BE``, space-separated, each
    once; anything else and None.
    """
    tags = [tag for tag in (value.split(" ") if isinstance(value, str) else value or []) if tag]
    if not tags or len(tags) > _UI_LOCALES_MAX:
        return None
    if not all(len(tag) <= _LANGUAGE_TAG_MAX and _LANGUAGE_TAG.fullmatch(tag) for tag in tags):
        return None
    return " ".join(dict.fromkeys(tags))


def prompt_from(value: str | None) -> str | None:
    """``prompt`` when every value in it is ``login``, ``consent``, ``select_account`` or
    ``create``, each once; otherwise None. ``none`` isn't allowed: its errors would need
    handling here.
    """
    if not value:
        return None
    values = value.split()
    if not values or not all(each in _PROMPTS for each in values):
        return None
    return " ".join(dict.fromkeys(values))
