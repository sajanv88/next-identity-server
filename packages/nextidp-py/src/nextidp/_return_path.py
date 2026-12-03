from __future__ import annotations

import re
from urllib.parse import quote, urljoin, urlsplit

_PLACEHOLDER = "http://nextidp.invalid"
_CONTROL = re.compile(r"[\x00-\x1f\x7f]")
_PROMPTS = frozenset({"login", "consent", "select_account"})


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
    query = f"?{url.query}" if url.query else ""
    fragment = f"#{url.fragment}" if url.fragment else ""
    return f"{path}{query}{fragment}"


def prompt_from(value: str | None) -> str | None:
    """``prompt`` when every value in it is ``login``, ``consent`` or ``select_account``, each
    once; otherwise None. ``none`` isn't allowed: its errors would need handling here.
    """
    if not value:
        return None
    values = value.split()
    if not values or not all(each in _PROMPTS for each in values):
        return None
    return " ".join(dict.fromkeys(values))
