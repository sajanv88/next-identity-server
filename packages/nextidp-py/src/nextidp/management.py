"""A service's side of Next-Identity Server's management API (MANAGEMENT_API=true on the server).

``Management`` here is synchronous; ``nextidp.aio.Management`` is the same for asyncio. A lookup
answers at once; ``sign_out``, ``disable`` and ``enable`` return a request that waits for an
admin, which ``request`` and ``requests`` check on. ``Management.organizations`` is the
organization API (ORGANIZATION_API=true), for the client an admin chose as the platform.
"""

from nextidp._management import (
    MANAGE_SCOPE,
    ORGANIZATIONS_ACCOUNTS_SCOPE,
    ORGANIZATIONS_DIRECTORY_SCOPE,
    ORGANIZATIONS_MANAGE_SCOPE,
    READ_SCOPE,
    DirectoryGroup,
    DirectoryGroupMembers,
    DirectoryGroupPage,
    DirectorySync,
    DirectoryToken,
    DirectoryTokenInfo,
    DomainCheck,
    ManagedRequest,
    ManagedRequestAction,
    ManagedRequestPage,
    ManagedRequestStatus,
    ManagedUser,
    ManagedUserStatus,
    ManagementError,
    ManagementRefusal,
    Organization,
    OrganizationAccountPage,
    OrganizationDomain,
    SetupLink,
)
from nextidp._sync.management import Management, Organizations

__all__ = [
    "MANAGE_SCOPE",
    "ORGANIZATIONS_ACCOUNTS_SCOPE",
    "ORGANIZATIONS_DIRECTORY_SCOPE",
    "ORGANIZATIONS_MANAGE_SCOPE",
    "READ_SCOPE",
    "DirectoryGroup",
    "DirectoryGroupMembers",
    "DirectoryGroupPage",
    "DirectorySync",
    "DirectoryToken",
    "DirectoryTokenInfo",
    "DomainCheck",
    "ManagedRequest",
    "ManagedRequestAction",
    "ManagedRequestPage",
    "ManagedRequestStatus",
    "ManagedUser",
    "ManagedUserStatus",
    "Management",
    "ManagementError",
    "ManagementRefusal",
    "Organization",
    "OrganizationAccountPage",
    "OrganizationDomain",
    "Organizations",
    "SetupLink",
]
