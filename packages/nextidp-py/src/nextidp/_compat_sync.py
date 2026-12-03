import threading
import time
from collections.abc import Callable

from nextidp._protocol import Issued
from nextidp._web import WebRequest, WebResponse

Lock = threading.Lock
sleep = time.sleep
Issue = Callable[[], Issued]
Route = Callable[[WebRequest], WebResponse]
