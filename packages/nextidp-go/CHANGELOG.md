# Changelog

## Unreleased

- Sign-in for web apps: `Routes`, `Middleware` and `RequireSession` for `net/http` (chi, `http.ServeMux`), and `fiberidp.Middleware` and `fiberidp.RequireSession` for Fiber v3. The authorization code flow with PKCE, a state and a nonce; the ID token checked before a session starts; sessions sealed in cookies in the npm and Python packages' format, split past 3800 bytes; refresh a minute before expiry, shared between requests carrying the same refresh token; sign-out with refresh token revocation and RP-initiated logout; `SignInPath` with `Prompt`, `LoginHint`, `UILocales`, `Organization` and `Reauthenticate`; userinfo; pushed authorization requests (RFC 9126). `returnTo` is checked again once normalised, as in the other packages since GHSA-5v47-8g5f-9wqx.
- APIs: `VerifyAccessToken` and `VerifyBearer` check JWT access tokens (`typ` at+jwt; RS256, PS256, ES256 or Ed25519, also under the deprecated `EdDSA` name; `iss`, `aud`, `exp` and `nbf` with 60 seconds of skew) against the issuer's keys, and opaque ones by introspection, kept a minute. `RequireToken` is `net/http` middleware for chi, `http.ServeMux` and the rest; a refused token is 401 or 403 with the RFC 6750 challenge, one that can't be checked is 503, never a pass.
- Protected resource metadata (RFC 9728): `ResourceMetadata()`, served at `/.well-known/oauth-protected-resource` and the API's path, and named in every challenge.
- Services: `ServiceToken` (client credentials) and `ExchangeToken` (RFC 8693), each kept until a minute before it expires, an exchanged one never past the token it came from, with one request shared between callers. `ServiceTransport` puts the token on requests to the allowed origins only, and sends a request again once after a 401.
- `fiberidp`: `RequireToken` and `ResourceMetadata` for Fiber v3, on Fiber's own context.
- `grpcidp`: a server guard with scopes per method, refusing any method it wasn't told about; `ServiceCredentials` and `ExchangedCredentials` for clients, over TLS (or loopback with `AllowInsecure`).
- `mcpidp`: `RequireBearerToken` and `TokenVerifier` for the MCP Go SDK, `TokenOf` for a tool's token, and `Metadata`.
