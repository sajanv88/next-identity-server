# Changelog

## Unreleased

- First version, not yet published: `NextIdp` (settings, checking JWT and opaque access tokens with Ed25519 beside RS256, PS256 and ES256, service tokens, token exchange, and HTTP handlers that send them), `NextIdp.AspNetCore` (the bearer handler, scope policies, RFC 6750 challenges, the fallback policy, RFC 9728 resource metadata) and `NextIdp.Grpc` (call credentials).
- Sign-in, in `NextIdp.AspNetCore`: `AddSignIn()` over ASP.NET Core's cookie and OpenID Connect handlers, `MapNextIdp()` (`/auth/login` with the npm package's rules for `returnTo`, `prompt`, `login_hint` and `ui_locales`, and `/auth/logout` with revocation and RP-initiated logout), pushed authorization requests that never fall back to an ordinary sign-in, the code redeemed and the ID token checked by nextidp (Basic authentication, `resource`, Ed25519, the nonce), refresh a minute before expiry shared per refresh token, userinfo, the signed-out marker, `GetNextIdpSessionAsync()`, `AddNextIdpUserToken()`, and a startup warning when Data Protection keys aren't shared.
