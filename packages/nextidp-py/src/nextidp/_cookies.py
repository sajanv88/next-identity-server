"""The Cookie header in, Set-Cookie headers out. A value too big for one cookie is split
across ``<name>.0``, ``<name>.1``, ... as the npm package does.
"""

from __future__ import annotations

import re
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from collections.abc import Mapping, Sequence

CHUNK_SIZE = 3800
_MAX_CHUNKS = 10
_EXPIRED = re.compile(r";\s*Max-Age=0(?:;|$)", re.IGNORECASE)


def parse_cookies(header: str | None) -> dict[str, str]:
    """The cookies a request carries; when a name comes twice, the first is kept."""
    jar: dict[str, str] = {}
    for pair in (header or "").split(";"):
        name, separator, value = pair.partition("=")
        name = name.strip()
        if not separator or not name or name in jar:
            continue
        value = value.strip()
        if len(value) >= 2 and value.startswith('"') and value.endswith('"'):  # noqa: PLR2004
            value = value[1:-1]
        jar[name] = value
    return jar


def _serialize(name: str, value: str, *, secure: bool, max_age: int, path: str = "/") -> str:
    parts = [f"{name}={value}", f"Path={path}", f"Max-Age={max_age}", "HttpOnly", "SameSite=Lax"]
    if secure:
        parts.append("Secure")
    return "; ".join(parts)


def _chunk_names(jar: Mapping[str, str], name: str) -> list[str]:
    prefix = f"{name}."
    return [key for key in jar if key.startswith(prefix) and key[len(prefix) :].isdigit()]


def read_cookie(jar: Mapping[str, str], name: str) -> str | None:
    """A value ``write_cookie`` wrote: the one cookie, or its chunks joined in order."""
    whole = jar.get(name)
    if whole:
        return whole
    parts: list[str] = []
    for index in range(_MAX_CHUNKS):
        part = jar.get(f"{name}.{index}")
        if part is None:
            break
        parts.append(part)
    return "".join(parts) or None


def write_cookie(
    jar: Mapping[str, str],
    name: str,
    value: str,
    *,
    secure: bool,
    max_age: int,
    path: str = "/",
) -> list[str]:
    """Set-Cookie headers that store ``value`` under ``name``, split if it's too big, and
    expire whatever the request still holds under that name that the new value doesn't
    overwrite.
    """
    headers: list[str] = []
    written: set[str] = set()
    if len(value) <= CHUNK_SIZE:
        headers.append(_serialize(name, value, secure=secure, max_age=max_age, path=path))
        written.add(name)
    else:
        count = -(-len(value) // CHUNK_SIZE)
        if count > _MAX_CHUNKS:
            message = "The session is too big to keep in cookies."
            raise ValueError(message)
        for index in range(count):
            chunk = f"{name}.{index}"
            piece = value[index * CHUNK_SIZE : (index + 1) * CHUNK_SIZE]
            headers.append(_serialize(chunk, piece, secure=secure, max_age=max_age, path=path))
            written.add(chunk)
    headers.extend(
        _serialize(stale, "", secure=secure, max_age=0, path=path)
        for stale in [name, *_chunk_names(jar, name)]
        if stale not in written and stale in jar
    )
    return headers


def clear_cookie(jar: Mapping[str, str], name: str, *, secure: bool, path: str = "/") -> list[str]:
    """Set-Cookie headers that expire ``name`` and every chunk of it the request holds."""
    names = dict.fromkeys([name, *_chunk_names(jar, name)])
    return [_serialize(stale, "", secure=secure, max_age=0, path=path) for stale in names]


def apply_set_cookies(header: str | None, set_cookies: Sequence[str]) -> str:
    """The Cookie header the rest of this request should see once ``set_cookies`` apply."""
    jar = parse_cookies(header)
    for line in set_cookies:
        pair = line.split(";", 1)[0]
        name, separator, value = pair.partition("=")
        if not separator or not name:
            continue
        if _EXPIRED.search(line):
            jar.pop(name, None)
        else:
            jar[name] = value
    return "; ".join(f"{name}={value}" for name, value in jar.items())
