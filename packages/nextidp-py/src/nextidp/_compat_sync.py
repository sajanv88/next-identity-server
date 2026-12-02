import threading
import time
from collections.abc import Callable
from typing import TypeAlias

from nextidp._protocol import Issued

Lock = threading.Lock
sleep = time.sleep
Issue: TypeAlias = Callable[[], Issued]
