"""Sign-in for apps, and OAuth for APIs, MCP servers and services, against Next-Identity Server
or any OpenID provider.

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
from nextidp._config import (
    DEFAULT_SCOPES,
    ApiConfig,
    IdpConfig,
    IdpOptions,
    ResourceMetadata,
    ServiceConfig,
)
from nextidp._return_path import safe_path
from nextidp._session import IdpUser, Session
from nextidp._sync.idp import Idp
from nextidp._sync.service_auth import ServiceTokenAuth
from nextidp._sync.sign_in import Refreshed
from nextidp._sync.store import MemoryStore, RedisStore, SessionStore
from nextidp._web import WebRequest, WebResponse
from nextidp.errors import SIGN_IN_ERROR_CODES, IdpError, IdpErrorCode, SignInErrorCode

__all__ = [
    "DEFAULT_SCOPES",
    "SIGN_IN_ERROR_CODES",
    "AccessToken",
    "ApiConfig",
    "Idp",
    "IdpConfig",
    "IdpError",
    "IdpErrorCode",
    "IdpOptions",
    "IdpUser",
    "MemoryStore",
    "MetadataAnswer",
    "RedisStore",
    "Refreshed",
    "ResourceMetadata",
    "ResourceMetadataDocument",
    "ServiceConfig",
    "ServiceTokenAuth",
    "Session",
    "SessionStore",
    "SignInErrorCode",
    "TokenRefusal",
    "WebRequest",
    "WebResponse",
    "__version__",
    "bearer_challenge",
    "bearer_token",
    "safe_path",
    "token_refusal",
]

__version__ = version("nextidp")
