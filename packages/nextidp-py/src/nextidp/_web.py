"""A request and a response with no framework in them: the adapters convert to and from these."""

from __future__ import annotations

from dataclasses import dataclass, field
from http import HTTPStatus
from typing import TYPE_CHECKING
from urllib.parse import parse_qs, urlsplit

if TYPE_CHECKING:
    from collections.abc import Mapping

MAX_FORM_BYTES = 64 * 1024


@dataclass(frozen=True, slots=True)
class WebRequest:
    """``url`` is on the app's own origin (``app_url``), never the Host header's."""

    method: str
    url: str
    headers: Mapping[str, str] = field(default_factory=dict)
    body: bytes = b""

    def header(self, name: str) -> str | None:
        lowered = name.lower()
        return next((value for key, value in self.headers.items() if key.lower() == lowered), None)

    def query(self) -> dict[str, str]:
        return {
            name: values[0]
            for name, values in parse_qs(urlsplit(self.url).query, keep_blank_values=True).items()
        }

    def path(self) -> str:
        return urlsplit(self.url).path

    def form(self) -> dict[str, str] | None:
        """An urlencoded form body, or None for anything else."""
        content_type = (self.header("content-type") or "").split(";", 1)[0].strip().lower()
        if content_type != "application/x-www-form-urlencoded" or len(self.body) > MAX_FORM_BYTES:
            return None
        try:
            fields = parse_qs(self.body.decode(), keep_blank_values=True)
        except UnicodeDecodeError:
            return None
        return {name: values[0] for name, values in fields.items()}


@dataclass(slots=True)
class WebResponse:
    status: int
    headers: list[tuple[str, str]] = field(default_factory=list)
    body: bytes = b""

    @property
    def set_cookies(self) -> list[str]:
        return [value for name, value in self.headers if name.lower() == "set-cookie"]


def redirect(location: str, status: int, set_cookies: list[str] | None = None) -> WebResponse:
    headers = [("Location", location), ("Cache-Control", "no-store")]
    headers += [("Set-Cookie", cookie) for cookie in set_cookies or []]
    return WebResponse(status, headers)


def plain(status: int, text: str, extra: Mapping[str, str] | None = None) -> WebResponse:
    headers = [("Content-Type", "text/plain; charset=utf-8"), ("Cache-Control", "no-store")]
    headers += list((extra or {}).items())
    return WebResponse(status, headers, text.encode())


UNAVAILABLE = "The sign-in service can't be reached. Try again in a moment."


def unavailable() -> WebResponse:
    return plain(HTTPStatus.SERVICE_UNAVAILABLE, UNAVAILABLE)
