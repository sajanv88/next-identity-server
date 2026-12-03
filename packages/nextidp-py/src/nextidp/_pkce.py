from __future__ import annotations

import base64
import hashlib
import secrets


def random_token() -> str:
    """256 random bits, base64url: a PKCE verifier (RFC 7636 4.1), a state or a nonce."""
    return secrets.token_urlsafe(32)


def challenge_for(verifier: str) -> str:
    """The S256 code challenge for a verifier: base64url(SHA-256(verifier))."""
    digest = hashlib.sha256(verifier.encode()).digest()
    return base64.urlsafe_b64encode(digest).decode().rstrip("=")
