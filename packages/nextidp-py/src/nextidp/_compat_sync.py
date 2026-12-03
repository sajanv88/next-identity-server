import threading
import time
from collections.abc import Callable

from nextidp._protocol import Issued

Lock = threading.Lock
sleep = time.sleep
Issue = Callable[[], Issued]
