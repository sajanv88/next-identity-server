# Changelog

## Unreleased

- A refresh token that couldn't be revoked at sign-out is logged as a warning; before, the failure was dropped silently.

## 0.1.0

- First version: `NextIdp` (settings, checking JWT and opaque access tokens with Ed25519 beside RS256, PS256 and ES256, service tokens, token exchange, and HTTP handlers that send them), `NextIdp.AspNetCore` (the bearer handler, scope policies, RFC 6750 challenges, the fallback policy, RFC 9728 resource metadata) and `NextIdp.Grpc` (call credentials).
- Sign-in, in `NextIdp.AspNetCore`: `AddSignIn()` over ASP.NET Core's cookie and OpenID Connect handlers, `MapNextIdp()` (`/auth/login` with the npm package's rules for `returnTo`, `prompt`, `login_hint` and `ui_locales`, and `/auth/logout` with revocation and RP-initiated logout), pushed authorization requests that never fall back to an ordinary sign-in, the code redeemed and the ID token checked by nextidp (Basic authentication, `resource`, Ed25519, the nonce), refresh a minute before expiry shared per refresh token, userinfo, the signed-out marker, `GetNextIdpSessionAsync()`, `AddNextIdpUserToken()`, and a startup warning when Data Protection keys aren't shared.
- Sessions in a store: `AddDistributedSessionStore()` keeps each session in the app's `IDistributedCache`, protected with Data Protection, under the npm package's keys, with only its key in the cookie. It adds `POST /auth/backchannel-logout` (logout tokens checked as in the npm and Python packages, then the `sid` or `sub` marked ended), and keeps a session another replica refreshed first instead of ending it over the rotated token.
- `INextIdpManagement` (`AddManagement()`), the management API's client: `FindUserByEmailAsync`, `FindUserByIdAsync`, `SignOutAsync`, `DisableAsync`, `EnableAsync`, `GetRequestAsync`, `ListRequestsAsync`, with the service's own token per scope, renewed once on a 401. Refusals are `NextIdpManagementException`.
- An ID token whose `nbf` is still in the future is refused (`invalid_id_token`); before, the check never saw `nbf`.
