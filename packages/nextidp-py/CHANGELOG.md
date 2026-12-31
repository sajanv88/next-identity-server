# Changelog

## Unreleased

- Receiving Next-Identity Server's webhooks: `Idp.verify_webhook(body, content_type=...)` (both clients) checks a Security Event Token against the issuer's keys, addressed to the service's `client_id`; `idp.webhook_event` is a FastAPI dependency (refusals answered by `install`), and `require_webhook` with `current_webhook()` does the same for Flask. New `WebhookEvent`, `WebhookConfig`, `WebhookErrorCode`, `webhook_error_answer` and the `invalid_webhook` error code.
- The README names `user.updated` among the webhook events, and says how to handle events that arrive out of order.

## 0.6.2

- A session keeps its `sid` when a refreshed ID token leaves it out, so back-channel logout still ends it.

## 0.6.1

- Signing out now also ends the session for older copies of its cookie.
- A response that sets a refreshed session cookie is marked `Cache-Control: private, no-store`.
- Access tokens and introspection read a string `aud` as one audience.
- A sign-in replaces the flow cookie an unfinished one left, so it no longer fails with `state_mismatch`.
- `error_path` keeps its own query and fragment when a failed sign-in adds `?error=`.

## 0.6.0

- The organization API's directory sync (SCIM, on a server with `SCIM=true`): `Organizations.directory`, `directory_token` and `revoke_directory_token` with the new `ORGANIZATIONS_DIRECTORY_SCOPE` (`organizations:directory`), and the groups its directory pushed, `groups`, `group_members` and `account_groups`, with `organizations:accounts`. New dataclasses `DirectorySync`, `DirectoryTokenInfo`, `DirectoryToken`, `DirectoryGroup`, `DirectoryGroupPage` and `DirectoryGroupMembers`.
- `setup_link(organization_id, directory_sync=True)` asks for the link with the directory scope too, so the setup page offers directory sync.

## 0.5.1

- Security: a sign-in's `return_to` is checked again after it's normalised, so it always stays on this app.

## 0.5.0

- `Organizations.end_setup_links(organization_id)` ends every setup link an organization was given, and the setup sessions they started (`POST /:id/setup-link/end`). It answers how many were live.
- `prompt=create` is passed on, and `sign_in_path(prompt="create")` adds it: sign-up first, for an invitation to someone who may have no account yet.
- `GET <base_path>/login?organization=<id>` passes on the organization someone is signing in to (a UUID, lowercased; anything else and none), pushed with PAR too, and `sign_in_path(return_to, organization=…)` adds it to a link. Next-Identity Server shows the organization's name and its company sign-in first.
- `Organizations.settings(organization_id, require_sso=…, require_two_factor=…)` and `Organizations.setup_link(organization_id)`, which answers a `SetupLink` (`url`, `expires_at`): a single-use link for the organization's own admin. `Organization` has `require_sso` and `require_two_factor`.
- `Management.organizations` (`Organizations`, in `nextidp.management` and `nextidp.aio`): Next-Identity Server's organization API (`ORGANIZATION_API=true` there), for the client an admin chose as the platform. `create`, `get`, `rename`, `set_domains`, `verify_domains` and `delete` with `organizations:manage` (`ORGANIZATIONS_MANAGE_SCOPE`); `accounts`, `find_account`, `sign_out`, `disable`, `enable` and `reset_two_factor` with `organizations:accounts` (`ORGANIZATIONS_ACCOUNTS_SCOPE`), which act at once on the accounts the organization manages. Every change takes `acting_user=`, sent as `X-Acting-User`. New dataclasses `Organization`, `OrganizationDomain`, `DomainCheck` and `OrganizationAccountPage`; new refusals `not_the_platform`, `exists`, `domain_taken` and `disabled_elsewhere`.

## 0.4.0

- `GET <base_path>/login?ui_locales=nl` passes the languages to show sign-in in on to the auth server (OIDC Core 3.1.2.1), pushed with PAR too: up to 10 tags shaped like `nl` or `nl-BE`, space-separated, each once; anything else and none at all.
- `sign_in_path(return_to, ui_locales=…)` adds them to a sign-in link, from a string or a list.

## 0.3.0

- `GET <base_path>/login?login_hint=…` passes the hint on to the auth server (OIDC Core 3.1.2.1), and pushes it with PAR. Next-Identity Server sends someone whose company signs them in straight to the company's sign-in page. It's trimmed; one past 254 characters or with a control character is left out.
- `sign_in_path(return_to, login_hint=…)` adds it to a sign-in link.

## 0.2.0

- `nextidp.management.Management` (and `nextidp.aio.Management` for asyncio): a service's side of Next-Identity Server's management API (on with `MANAGEMENT_API=true` there). `find_user` answers at once; `sign_out`, `disable` and `enable` file a request that waits for an admin; `request` and `requests(status=, user_id=, since=, page=)` check on them. Results are frozen dataclasses with aware `datetime`s.
- Its token is the service's own, per scope (`management:users.read`, `management:users.manage`), kept, and renewed once when the API refuses it. It can share an `Idp` (`Management(idp)`).
- A refusal raises `ManagementError`, an `IdpError` with the new code `management_refused` and the API's code in `refusal`; no answer is `management_unavailable`.

## 0.1.0

nextidp for Python: an app's sign-in, and the API and MCP server side, ported from the npm package's 0.3.0.

Sign-in:

- The authorization code flow with PKCE S256, a state and a nonce, at `GET <base_path>/login` and `/callback`. The ID token is checked: signature, issuer, audience and `azp`, expiry and nonce.
- `POST <base_path>/logout` revokes the refresh token, and with `sign_out_of_idp` ends the session at the auth server too (`id_token_hint`). `POST <base_path>/refresh` refreshes the session.
- Sessions in an encrypted cookie (JWE `dir` + A256GCM, a key per purpose by HKDF), split past 3800 characters, with secret rotation. The format is the npm package's: either package opens the other's cookies.
- `refresh_if_needed`: refreshed shortly before the access token expires, one refresh per refresh token shared between concurrent requests for 30 seconds; only a 400 or 401 ends the session.
- `pushed_authorization` (RFC 9126), `prompt` passed on for `login`, `consent` and `select_account`, `reauthenticate_after_sign_out`, and `userinfo` for the email, name and picture.
- Sessions in a store (`MemoryStore`, `RedisStore` over a redis-py client, or any `SessionStore`), with only a sealed reference in the cookie, keyed as the npm package keys them. With a store, `POST <base_path>/backchannel-logout` (OIDC Back-Channel Logout 1.0) ends the app's sessions from an auth-server session, or every session of a person.
- `nextidp.fastapi`: `install(app, sign_in=True)` (`SignInMiddleware`), `session` and `require_session`. `nextidp.flask`: `Idp(app, sign_in=True)`, `current_session` and `require_session`.

APIs and MCP servers:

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
