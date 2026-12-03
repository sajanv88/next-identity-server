"""What an app keeps after a sign-in, and while one is in progress. Sealed in the same JSON
shape as the npm package's (camelCase keys), so the two can share cookies and a store.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from collections.abc import Mapping

FLOW_PURPOSE = "nextidp:flow"
SESSION_PURPOSE = "nextidp:session"
FLOW_MAX_AGE = 600
_MAX_PROFILE_TEXT = 1024


def _text(value: object) -> str | None:
    return value if isinstance(value, str) and value else None


def _number(value: object) -> float | None:
    return value if isinstance(value, int | float) and not isinstance(value, bool) else None


@dataclass(frozen=True, slots=True)
class Flow:
    verifier: str
    state: str
    nonce: str
    return_to: str

    def payload(self) -> dict[str, object]:
        return {
            "verifier": self.verifier,
            "state": self.state,
            "nonce": self.nonce,
            "returnTo": self.return_to,
        }


def parse_flow(payload: Mapping[str, object] | None) -> Flow | None:
    if payload is None:
        return None
    values = [payload.get(name) for name in ("verifier", "state", "nonce", "returnTo")]
    if not all(isinstance(value, str) for value in values):
        return None
    verifier, state, nonce, return_to = (str(value) for value in values)
    return Flow(verifier, state, nonce, return_to)


@dataclass(frozen=True, slots=True)
class Profile:
    """What userinfo said about the person: these fields only, so the cookie stays small."""

    email: str | None = None
    email_verified: bool | None = None
    name: str | None = None
    picture: str | None = None

    def payload(self) -> dict[str, object]:
        fields = {
            "email": self.email,
            "email_verified": self.email_verified,
            "name": self.name,
            "picture": self.picture,
        }
        return {name: value for name, value in fields.items() if value is not None}


def _short(value: object) -> str | None:
    text = _text(value)
    return text if text is not None and len(text) <= _MAX_PROFILE_TEXT else None


def profile_from(answer: Mapping[str, object]) -> Profile | None:
    """The profile fields of a userinfo answer, and nothing else; None if it has none."""
    verified = answer.get("email_verified")
    profile = Profile(
        email=_short(answer.get("email")),
        email_verified=verified if isinstance(verified, bool) else None,
        name=_short(answer.get("name")),
        picture=_short(answer.get("picture")),
    )
    return profile if profile.payload() else None


def _parse_profile(value: object) -> Profile | None:
    if not isinstance(value, dict):
        return None
    verified = value.get("email_verified")
    return Profile(
        email=_text(value.get("email")),
        email_verified=verified if isinstance(verified, bool) else None,
        name=_text(value.get("name")),
        picture=_text(value.get("picture")),
    )


@dataclass(frozen=True, slots=True, kw_only=True)
class StoredSession:
    claims: Mapping[str, object] = field(repr=False)
    access_token: str = field(repr=False)
    access_token_expires_at: float
    refresh_token: str | None = field(default=None, repr=False)
    id_token: str | None = field(default=None, repr=False)
    scope: str | None = None
    profile: Profile | None = None

    def payload(self) -> dict[str, object]:
        payload: dict[str, object] = {
            "claims": dict(self.claims),
            "accessToken": self.access_token,
            "accessTokenExpiresAt": self.access_token_expires_at,
        }
        optional = {
            "refreshToken": self.refresh_token,
            "idToken": self.id_token,
            "scope": self.scope,
            "profile": self.profile.payload() if self.profile else None,
        }
        payload.update({name: value for name, value in optional.items() if value is not None})
        return payload


def parse_stored_session(payload: Mapping[str, object] | None) -> StoredSession | None:
    if payload is None:
        return None
    claims = payload.get("claims")
    access_token = payload.get("accessToken")
    expires_at = _number(payload.get("accessTokenExpiresAt"))
    optional = [payload.get(name) for name in ("refreshToken", "idToken", "scope")]
    if (
        not isinstance(claims, dict)
        or not isinstance(access_token, str)
        or expires_at is None
        or not all(value is None or isinstance(value, str) for value in optional)
    ):
        return None
    refresh_token, id_token, scope = (
        value if isinstance(value, str) else None for value in optional
    )
    return StoredSession(
        claims=claims,
        access_token=access_token,
        access_token_expires_at=expires_at,
        refresh_token=refresh_token,
        id_token=id_token,
        scope=scope,
        profile=_parse_profile(payload.get("profile")),
    )


@dataclass(frozen=True, slots=True)
class IdpUser:
    """The person signed in: the ID token's standard claims, or userinfo's when it's on."""

    id: str
    """``sub``: stable for this person at this auth server."""
    email: str | None = None
    email_verified: bool | None = None
    name: str | None = None
    picture: str | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class Session:
    """A signed-in session as the app reads it. The refresh token stays inside nextidp."""

    user: IdpUser
    claims: Mapping[str, object] = field(repr=False)
    """Every claim of the ID token, checked."""
    access_token: str = field(repr=False)
    """For calling APIs as this person: ``Authorization: Bearer <access_token>``."""
    access_token_expires_at: float
    """Seconds since the epoch."""
    scope: str | None
    can_refresh: bool
    """Whether there's a refresh token: ``offline_access`` was granted."""


def to_session(stored: StoredSession) -> Session:
    claims = stored.claims
    profile = stored.profile
    from_profile = profile is not None and _text(profile.email) is not None
    email = profile.email if profile is not None and from_profile else _text(claims.get("email"))
    claimed = claims.get("email_verified")
    verified = profile.email_verified if profile is not None and from_profile else claimed
    user = IdpUser(
        id=str(claims.get("sub") or ""),
        email=email,
        email_verified=verified if isinstance(verified, bool) else None,
        name=(profile.name if profile else None) or _text(claims.get("name")),
        picture=(profile.picture if profile else None) or _text(claims.get("picture")),
    )
    return Session(
        user=user,
        claims=claims,
        access_token=stored.access_token,
        access_token_expires_at=stored.access_token_expires_at,
        scope=stored.scope,
        can_refresh=bool(stored.refresh_token),
    )
