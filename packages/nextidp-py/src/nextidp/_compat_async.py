from collections.abc import Awaitable, Callable
from typing import TypeAlias

import anyio

from nextidp._protocol import Issued

Lock = anyio.Lock
sleep = anyio.sleep
Issue: TypeAlias = Callable[[], Awaitable[Issued]]
