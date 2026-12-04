"""A service's side of Next-Identity Server's management API (MANAGEMENT_API=true on the server).

``Management`` here is synchronous; ``nextidp.aio.Management`` is the same for asyncio. A lookup
answers at once; ``sign_out``, ``disable`` and ``enable`` return a request that waits for an
admin, which ``request`` and ``requests`` check on.
"""

from nextidp._management import (
    MANAGE_SCOPE,
    READ_SCOPE,
    ManagedRequest,
    ManagedRequestAction,
    ManagedRequestPage,
    ManagedRequestStatus,
    ManagedUser,
    ManagedUserStatus,
    ManagementError,
    ManagementRefusal,
)
from nextidp._sync.management import Management

__all__ = [
    "MANAGE_SCOPE",
    "READ_SCOPE",
    "ManagedRequest",
    "ManagedRequestAction",
    "ManagedRequestPage",
    "ManagedRequestStatus",
    "ManagedUser",
    "ManagedUserStatus",
    "Management",
    "ManagementError",
    "ManagementRefusal",
]
