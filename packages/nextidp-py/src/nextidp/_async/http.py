from __future__ import annotations

from dataclasses import dataclass
from http import HTTPStatus
from typing import TYPE_CHECKING

import httpx

from nextidp._compat_async import sleep

if TYPE_CHECKING:
    from collections.abc import Mapping

_TIMEOUT_SECONDS = 10.0
_READ_ATTEMPTS = 3
_RETRY_DELAY_SECONDS = 0.25


class RequestFailedError(Exception):
    """A request that got no answer. Holds only a message, never the request or its headers."""


@dataclass(frozen=True, slots=True)
class Answer:
    status: int
    data: object

    @property
    def ok(self) -> bool:
        return HTTPStatus.OK <= self.status < HTTPStatus.MULTIPLE_CHOICES


def _answer(response: httpx.Response) -> Answer:
    try:
        data: object = response.json()
    except ValueError:
        data = None
    return Answer(response.status_code, data)


class Http:
    """Requests to the auth server.

    Reads are retried on network errors and 5xx; posts never are, since a token request may
    already have been spent.
    """

    def __init__(self, client: httpx.AsyncClient | None = None) -> None:
        self._client = client or httpx.AsyncClient(timeout=_TIMEOUT_SECONDS)
        self._owned = client is None

    async def get(self, url: str, headers: Mapping[str, str] | None = None) -> Answer:
        for attempt in range(_READ_ATTEMPTS):
            last = attempt == _READ_ATTEMPTS - 1
            try:
                answer = await self._send("GET", url, headers)
            except RequestFailedError:
                if last:
                    raise
            else:
                if answer.status < HTTPStatus.INTERNAL_SERVER_ERROR or last:
                    return answer
            await sleep(_RETRY_DELAY_SECONDS * 2**attempt)
        raise RequestFailedError("The request failed.")

    async def post_form(
        self, url: str, form: Mapping[str, str], headers: Mapping[str, str] | None = None
    ) -> Answer:
        return await self._send("POST", url, headers, form)

    async def post_json(
        self, url: str, body: Mapping[str, object], headers: Mapping[str, str] | None = None
    ) -> Answer:
        """A JSON body, never retried, like the form posts."""
        return await self._send("POST", url, headers, json=body)

    async def _send(
        self,
        method: str,
        url: str,
        headers: Mapping[str, str] | None,
        form: Mapping[str, str] | None = None,
        *,
        json: Mapping[str, object] | None = None,
    ) -> Answer:
        try:
            response = await self._client.request(
                method,
                url,
                headers={"Accept": "application/json", **(headers or {})},
                data=dict(form) if form is not None else None,
                json=dict(json) if json is not None else None,
                follow_redirects=False,
            )
        except httpx.HTTPError as error:
            failure = type(error).__name__
        else:
            return _answer(response)
        raise RequestFailedError(f"The request failed: {failure}.")

    async def aclose(self) -> None:
        if self._owned:
            await self._client.aclose()
