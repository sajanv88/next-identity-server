from collections.abc import Awaitable, Callable

import anyio

from nextidp._protocol import Issued
from nextidp._web import WebRequest, WebResponse

Lock = anyio.Lock
sleep = anyio.sleep
Issue = Callable[[], Awaitable[Issued]]
Route = Callable[[WebRequest], Awaitable[WebResponse]]
