# Changelog

## Unreleased

- Receiving Next-Identity Server's webhooks: `AddWebhooks()` (checks `ClientId` at startup) and `IWebhookVerifier`, which checks a Security Event Token against the issuer's keys, addressed to the service's `ClientId`; `MapNextIdpWebhook(pattern, handler)` in NextIdp.AspNetCore, an anonymous POST endpoint that answers 202, RFC 8935's 400 or 503. New `NextIdpWebhook`, `WebhookErrors`, `NextIdpException.WebhookError` and the `invalid_webhook` error code.
- The README names `user.updated` among the webhook events, and says how to handle events that arrive out of order.

## 0.3.1

- Signing out now also ends the session for older copies of its cookie.
- Introspection reads a string `aud` as one audience.

## 0.3.0

- The organization API's directory sync (SCIM, on a server with `SCIM=true`): `INextIdpOrganizations.GetDirectoryAsync`, `CreateDirectoryTokenAsync` and `RevokeDirectoryTokenAsync` with the new `OrganizationScopes.Directory` (`organizations:directory`), and the groups its directory pushed, `ListGroupsAsync`, `ListGroupMembersAsync` and `ListAccountGroupsAsync`, with `organizations:accounts`. New records `DirectorySync`, `DirectoryTokenInfo`, `DirectoryToken`, `DirectoryGroup`, `DirectoryGroupPage` and `DirectoryGroupMembers`.
- `CreateSetupLinkAsync(id, directorySync: true)` asks for the link with the directory scope too, so the setup page offers directory sync.
- An implementation of `INextIdpOrganizations` outside nextidp needs the seven new members.

## 0.2.1

- Security: a sign-in's `returnTo` is checked again after it's normalised, so it always stays on this app.

## 0.2.0

- `INextIdpOrganizations.EndSetupLinksAsync` ends every setup link an organization was given, and the setup sessions they started (`POST /:id/setup-link/end`). It answers how many were live. An implementation of `INextIdpOrganizations` outside nextidp needs it too.
- `prompt=create` is passed on: sign-up first, for an invitation to someone who may have no account yet.
- `GET /auth/login?organization=<id>` passes on the organization someone is signing in to (a UUID, lowercased; anything else and none), pushed with PAR too. Next-Identity Server shows the organization's name and its company sign-in first.
- `INextIdpOrganizations.UpdateSettingsAsync` (`OrganizationSettings`, `RequireSso`, `RequireTwoFactor`) and `CreateSetupLinkAsync` (a `SetupLink`: a single-use link for the organization's own admin). `Organization` has `RequireSso` and `RequireTwoFactor`. An implementation of `INextIdpOrganizations` outside nextidp needs the two new members.
- `INextIdpManagement.Organizations`, also injectable as `INextIdpOrganizations`: Next-Identity Server's organization API (`ORGANIZATION_API=true` there), for the client an admin chose as the platform. `CreateAsync`, `GetAsync`, `RenameAsync`, `SetDomainsAsync`, `VerifyDomainsAsync` and `DeleteAsync` with `organizations:manage`; `ListAccountsAsync`, `FindAccountByEmailAsync`, `FindAccountByIdAsync`, `SignOutAsync`, `DisableAsync`, `EnableAsync` and `ResetTwoFactorAsync` with `organizations:accounts`, which act at once on the accounts the organization manages. Every change takes `actingUser`, sent as `X-Acting-User`. New `OrganizationScopes`, the records `Organization`, `OrganizationDomain`, `NewOrganization`, `DomainCheck` and `OrganizationAccountPage`, and the refusals `NotThePlatform`, `Exists`, `DomainTaken` and `DisabledElsewhere`.
- `INextIdpManagement` has a new member, `Organizations`: a class of your own that implements the interface (a test double) needs it too.
- A refresh token that couldn't be revoked at sign-out is logged as a warning; before, the failure was dropped silently.

## 0.1.0

- First version: `NextIdp` (settings, checking JWT and opaque access tokens with Ed25519 beside RS256, PS256 and ES256, service tokens, token exchange, and HTTP handlers that send them), `NextIdp.AspNetCore` (the bearer handler, scope policies, RFC 6750 challenges, the fallback policy, RFC 9728 resource metadata) and `NextIdp.Grpc` (call credentials).
- Sign-in, in `NextIdp.AspNetCore`: `AddSignIn()` over ASP.NET Core's cookie and OpenID Connect handlers, `MapNextIdp()` (`/auth/login` with the npm package's rules for `returnTo`, `prompt`, `login_hint` and `ui_locales`, and `/auth/logout` with revocation and RP-initiated logout), pushed authorization requests that never fall back to an ordinary sign-in, the code redeemed and the ID token checked by nextidp (Basic authentication, `resource`, Ed25519, the nonce), refresh a minute before expiry shared per refresh token, userinfo, the signed-out marker, `GetNextIdpSessionAsync()`, `AddNextIdpUserToken()`, and a startup warning when Data Protection keys aren't shared.
- Sessions in a store: `AddDistributedSessionStore()` keeps each session in the app's `IDistributedCache`, protected with Data Protection, under the npm package's keys, with only its key in the cookie. It adds `POST /auth/backchannel-logout` (logout tokens checked as in the npm and Python packages, then the `sid` or `sub` marked ended), and keeps a session another replica refreshed first instead of ending it over the rotated token.
- `INextIdpManagement` (`AddManagement()`), the management API's client: `FindUserByEmailAsync`, `FindUserByIdAsync`, `SignOutAsync`, `DisableAsync`, `EnableAsync`, `GetRequestAsync`, `ListRequestsAsync`, with the service's own token per scope, renewed once on a 401. Refusals are `NextIdpManagementException`.
- An ID token whose `nbf` is still in the future is refused (`invalid_id_token`); before, the check never saw `nbf`.
