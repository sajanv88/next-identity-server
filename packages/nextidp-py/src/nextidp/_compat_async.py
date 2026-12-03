from collections.abc import Awaitable, Callable

import anyio

from nextidp._protocol import Issued

Lock = anyio.Lock
sleep = anyio.sleep
Issue = Callable[[], Awaitable[Issued]]
