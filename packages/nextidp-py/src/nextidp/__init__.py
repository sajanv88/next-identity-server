"""OAuth for APIs, MCP servers and services, against Next-Identity Server or any OpenID provider.

``Idp`` here is synchronous, for Flask and other WSGI apps; ``nextidp.aio.Idp`` is the same
for asyncio.
"""

from importlib.metadata import version

from nextidp._access_token import (
    AccessToken,
    MetadataAnswer,
    ResourceMetadataDocument,
    TokenRefusal,
    bearer_challenge,
    bearer_token,
    token_refusal,
)
from nextidp._config import ApiConfig, IdpOptions, ResourceMetadata, ServiceConfig
from nextidp._sync.idp import Idp
from nextidp._sync.service_auth import ServiceTokenAuth
from nextidp.errors import IdpError, IdpErrorCode

__all__ = [
    "AccessToken",
    "ApiConfig",
    "Idp",
    "IdpError",
    "IdpErrorCode",
    "IdpOptions",
    "MetadataAnswer",
    "ResourceMetadata",
    "ResourceMetadataDocument",
    "ServiceConfig",
    "ServiceTokenAuth",
    "TokenRefusal",
    "__version__",
    "bearer_challenge",
    "bearer_token",
    "token_refusal",
]

__version__ = version("nextidp")
