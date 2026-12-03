# Changelog

## Unreleased

The API and MCP server side of nextidp, ported from the npm package's 0.3.0.

- `Idp` (synchronous) and `nextidp.aio.Idp` (asyncio), one API generated from one source.
- `verify_access_token` and `verify_bearer`: a JWT access token (RFC 9068, signed with RS256, PS256, ES256 or Ed25519) against the issuer's keys, an opaque one by introspection (RFC 7662, kept a minute at most), then scopes. Refusals carry RFC 6750's challenge with the scopes and the protected resource metadata URL. A token that can't be checked is never a pass.
- Protected resource metadata (RFC 9728) with `resource_metadata`.
- `exchange_token` (RFC 8693), kept no longer than the token it came from.
- `service_token` (client credentials) and `service_token_auth`, an httpx auth that sends the token only to the API's origins and renews it once on a 401.
- `nextidp.fastapi`: `Idp.require_token` for `Security(..., scopes=)`, `install`, `lifespan`.
- `nextidp.flask`: the `Idp` extension, `require_token` and `current_token`.
- `nextidp.mcp`: `TokenVerifier` and `auth_settings` for the MCP Python SDK.

Two differences from the npm package: an `http://` issuer is refused unless it's on this machine or `allow_http` is set, since Python has no `NODE_ENV` to tell production by; and an Edwards-curve token must name `Ed25519`, as `EdDSA` is deprecated (RFC 9864).

## 0.0.1

Holds the name on PyPI. No API yet.
