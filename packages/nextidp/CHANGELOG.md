# Changelog

## Unreleased

- Receiving Next-Identity Server's webhooks: `auth.webhook(handler)` for Next.js and the core, Express and Hono, a plugin for Fastify (`auth.webhook(path, handler)`), and `WebhookGuard` with `@CurrentWebhook()` for NestJS; `auth.verifyWebhook(request)` and `auth.webhookErrorResponse(error)` to check one yourself. Each is a Security Event Token checked against the issuer's keys and addressed to the service's `clientId`. New types `WebhookEvent`, `WebhookEventType`, `WebhookErrorCode`, `WebhookOptions`, `WebhookHandler` and `WebhookConfig`, and the `invalid_webhook` error code.
- `user.updated` among the webhook event types, and how to handle events that arrive out of order.

## 0.9.2

- A session keeps its `sid` when a refreshed ID token leaves it out, so back-channel logout still ends it.

## 0.9.1

- Signing out now also ends the session for older copies of its cookie.
- A response that sets a refreshed session cookie is marked `Cache-Control: private, no-store`.
- Introspection reads a string `aud` as one audience.
- A sign-in replaces the flow cookie an unfinished one left, so it no longer fails with `state_mismatch`.

## 0.9.0

- The organization API's directory sync (SCIM, on a server with `SCIM=true`): `organizations.directory(id)`, `directoryToken(id)` and `revokeDirectoryToken(id)` with the new `ORGANIZATION_SCOPES.directory` (`organizations:directory`), and the groups its directory pushed, `groups(id)`, `groupMembers(id, groupId)` and `accountGroups(id, userId)`, with `organizations:accounts`. New types `DirectorySync`, `DirectoryToken`, `DirectoryGroup`, `DirectoryGroupPage` and `DirectoryGroupMembers`.
- `setupLink(id, { directorySync: true })` asks for the link with the directory scope too, so the setup page offers directory sync. New type `SetupLinkOptions`.

## 0.8.1

- Security: a sign-in's `returnTo` is checked again after it's normalised, so it always stays on this app.

## 0.8.0

- `organizations.endSetupLinks(id)` ends every setup link an organization was given, and the
  setup sessions they started (`POST /:id/setup-link/end`). It returns how many were live.
- `prompt=create` is passed on (and `signInPath`'s `prompt` takes it): sign-up first, for an
  invitation to someone who may have no account yet.
- `GET <basePath>/login?organization=<id>` passes on the organization someone is signing in
  to (a UUID, lowercased; anything else and none), and `signInPath`'s `organization` adds it to
  a link. With PAR it's pushed with the rest. Next-Identity Server shows the organization's name
  and its company sign-in first.
- `organizations.settings(id, { requireSso, requireTwoFactor })` and
  `organizations.setupLink(id)` (a single-use link, `{ url, expiresAt }`, for the organization's
  own admin). Organizations carry `requireSso` and `requireTwoFactor`.
- `management()` has an `organizations` group for Next-Identity Server's organization API
  (`ORGANIZATION_API=true` there), for the client an admin chose as the platform: `create`,
  `get`, `rename`, `setDomains`, `verifyDomains` and `delete` with `organizations:manage`;
  `accounts`, `findAccount`, `signOut`, `disable`, `enable` and `resetTwoFactor` with
  `organizations:accounts`, which act at once on the accounts the organization manages. Every
  change takes `{ actingUser }`, sent as `X-Acting-User`. `ORGANIZATION_SCOPES`, and the
  refusals `not_the_platform`, `exists`, `domain_taken` and `disabled_elsewhere`.

## 0.7.1

- An API answers 503 when the auth server's keys can't be fetched, as it already did when
  discovery couldn't be. Before, once the kept keys were ten minutes old and the keys endpoint
  didn't answer, each JWT was refused as `invalid_token` (401), which told a client to sign in
  again instead of to retry. It was never let through.

## 0.7.0

- `GET <basePath>/login?ui_locales=nl` passes the languages to show sign-in in on to the auth
  server (OIDC Core 3.1.2.1), pushed with PAR too: up to 10 tags shaped like `nl` or `nl-BE`,
  space-separated, each once; anything else and none at all. `signInPath`'s `uiLocales` takes a
  string or a list.

## 0.6.1

- Trailing slashes are trimmed in linear time. The regular expression used before backtracked
  over every run of slashes, and one place ran it on the request's path: the protected resource
  metadata route of every adapter, which anyone can call. A path of 16,000 slashes held the
  event loop for about 70 ms, 64,000 for a second.

## 0.6.0

- `GET <basePath>/login?login_hint=…` passes the hint on to the auth server (OIDC Core
  3.1.2.1), and pushes it with PAR. Next-Identity Server sends someone whose company signs them
  in straight to the company's sign-in page. It's trimmed; one past 254 characters or with a
  control character is left out.
- `signInPath(returnTo, { loginHint })` adds it to a sign-in link.

## 0.5.0

### Managing accounts

- `nextidp/management`: a service's side of Next-Identity Server's management API (on with
  `MANAGEMENT_API=true` there). `management()` takes the service's settings (IDP_ISSUER,
  IDP_CLIENT_ID, IDP_CLIENT_SECRET) and gives `findUser` (at once), `signOut`, `disable` and
  `enable`, which file a request that waits for an admin, and `request(id)` and
  `requests({ status, userId, since, page })` to check on them.
- Its token is the service's own (client credentials), asked for per scope
  (`management:users.read`, `management:users.manage`) for the API's resource, kept, and renewed
  once when the API refuses it.
- A refusal is a `ManagementError` (`isManagementError`): an `IdpError` with the new code
  `management_refused` and the API's code in `refusal`. No answer is `management_unavailable`.
- NestJS: `IdpModule.forRoot(settings, { management: true })` and `forRootAsync` provide one
  under the new `MANAGEMENT` token.

## 0.4.0

- Access, ID and logout tokens signed with `Ed25519` are accepted: RFC 9864's fully specified
  name for an Edwards-curve signature. The name it deprecates, `EdDSA`, still works for now and
  will be dropped in a later release, as nextidp for Python already has.

## 0.3.0

### Pushed authorization requests

- `pushedAuthorization`: `/login` posts the sign-in's parameters to the auth server's PAR
  endpoint first (RFC 9126), authenticated as at the token endpoint (Basic for a confidential
  client, `client_id` alone for a public one), and sends the browser to authorize with only
  `client_id` and the `request_uri` it got back. `false` by default; `"auto"` pushes when
  discovery advertises `pushed_authorization_request_endpoint`; `true` requires it.
- The push is made when `/login` is opened, tried once, and never followed by an ordinary
  authorize request: a refusal, no answer, or (with `true`) no endpoint answers 503 and
  reports an `IdpError` with the new code `pushed_authorization_failed` through `onError`.

## 0.2.0

### MCP servers

- `resourceMetadata` (IDP_RESOURCE_METADATA): an API publishes its protected resource
  metadata (RFC 9728), the document MCP clients read to find the auth server, at
  `/.well-known/oauth-protected-resource` followed by the audience's path: `resource`,
  `authorization_servers`, `bearer_methods_supported`, and with `{ scopes, name }`,
  `scopes_supported` (never `offline_access`) and `resource_name`. Readable from any origin.
  The audience must then be an http(s) URL.
- Each adapter serves it: `resourceMetadata()` in `nextidp/express` and `nextidp/hono`
  (middleware), `nextidp/fastify` (a plugin, for the whole app), `nextidp/node` (`(req, res)`,
  true when it answered) and `nextidp/next` (`{ GET, OPTIONS }` for a catch-all route). The
  core has `resourceMetadataDocument()` and `resourceMetadataResponse(request)`.
- Token refusals name the protected resource metadata in `WWW-Authenticate`
  (`resource_metadata="…"`), and every scope the route needs (`scope="…"`) on the 401 too,
  not only the 403. `IdpError` carries both (`scopes`, `resourceMetadata`).
- `exchangeToken({ subjectToken, resource, scopes })`: token exchange (RFC 8693) with this
  service's own credentials, for an MCP server that calls another API as the person. Kept
  until a minute before it expires and never past the subject token, per subject, API and
  scopes, one request shared between concurrent calls; a refusal is never kept and throws
  `token_exchange_failed`.
- `AccessToken.raw`: the token as the caller sent it, for `exchangeToken`.

## 0.1.5

### Fastify

- `nextidp/fastify`, for Fastify 5 (an optional peer dependency). `auth.fastify()` is a
  plugin that answers nextidp's routes and reads the session for every request, refreshed
  before it expires, in every plugin and prefix of the app; `auth.sessionOf(request)` gives
  it. `auth.requireSession()` and `auth.requireToken({ scopes })` are hooks for a route's
  `onRequest` (or `preHandler`), and `auth.tokenOf(request)` gives the checked token. As with
  Hono, a token that can't be checked now gets 503. The sign-out form needs no form parser,
  and a refreshed session's cookie goes out beside the route's own.

## 0.1.4

### Sign-in

- `GET <basePath>/login?prompt=…` passes `prompt` on to the auth server: `login`, `consent`
  or `select_account`, or several separated by spaces. Any other value, `none` included, is
  left out, and nothing else in the query is passed on. `signInPath(returnTo, { prompt })`
  builds the link.
- `reauthenticateAfterSignOut` (default `false`): a sign-out leaves a small marker cookie
  (`<prefix>.signed-out`, `__Secure-` on https, on `basePath` only, 30 days), and the next
  sign-in sends `prompt=login` and clears it, so a shared computer doesn't sign the next person
  in as the last. A link with `reauthenticate=false` (a "Create account" link) opts out and
  leaves the marker; a `prompt` in the link wins over it.
- `userinfo` (default `false`): the email, `email_verified`, name and picture from the
  userinfo endpoint, merged into `session.user` after sign-in and after a refresh that brings
  a new ID token (kept otherwise), for auth servers that leave them out of the ID token.
  Best effort: a failure, or an answer about another `sub`, goes to `onError` and the
  sign-in goes ahead. `session.claims` stays the ID token's.

### Next.js

- `routes()` answers a fetch of the login route by Next's client router (a `<Link>`,
  `router.push` or a prefetch: the `rsc` header) with a 200 "Sign-in needs a full page load."
  and no cookie, instead of a redirect it can't follow. The router then loads it as a whole
  page, and a sign-in under way keeps its flow cookie.

## 0.1.3

### Hono, and edge runtimes

- `nextidp/hono`: `routes()`, `middleware()` (the session as `c.get("session")`, refreshed
  before it expires), `requireSession()` and `requireToken()` (the token as
  `c.get("token")`), with the `IdpEnv` type for `new Hono<IdpEnv>()`. A refreshed cookie
  reaches any response the handler makes, its own `Response` included.
- Runs on edge runtimes (Cloudflare Workers, Vercel Edge, Deno, Bun): the tests bundle the
  core and the Hono adapter for a platform without Node built-ins and run them in Cloudflare's
  `workerd`, with no Node compatibility: sign-in, refresh, sign-out, back-channel logout,
  API tokens and service tokens.

## 0.1.2

The first release with code in it: sign-in for Next.js, Express and Node, API protection
for NestJS, Express and Next.js, service tokens, and sessions in a store with back-channel
logout.

### Sign-in for Next.js (App Router)

- `idp()` from `nextidp/next`: `routes()`, `proxy()`, `session()`, `requireSession()`.
- The core from `nextidp`, without a framework: `handler()`, `getSession()`,
  `refreshIfNeeded()`, `userInfo()`, `signInPath()`.
- The authorization code flow with PKCE (S256), the state and nonce checked, and the ID token
  verified (signature, `iss`, `aud`, `azp`, `exp`, `iat`, nonce).
- The session in an encrypted cookie (A256GCM, a key per purpose from HKDF), split when it's
  over 4 KB, with secret rotation.
- Refresh before expiry in the proxy, shared between concurrent requests. Sign-out revokes
  the refresh token, and can end the auth server's session too (RP-initiated logout).
- ES module and CommonJS builds, with types for each.

### Sign-in for Express and Node

- `nextidp/express`: `express()` middleware (nextidp's routes, and the session read and
  refreshed on every other request), `requireSession()` and `sessionOf(req)`.
- `nextidp/node` for Node's own HTTP server: `handle(req, res)`, `session(req, res)` and
  `requireSession(req, res)`.
- A signed-out GET goes to sign in and comes back after; anything else gets 401.
- The URL is always on `appUrl`'s origin, never from the Host header. Forms a body parser
  already read are taken from it; others are read up to 64 KB (413 past that).
- A refresh happens only while the response's headers can still be set, so a rotated refresh
  token is never lost.

### Sessions in a store, and back-channel logout

- The `store` option (`SessionStore`: `get`, `set`, `delete` over strings), and
  `memoryStore()` for one process. The cookie then holds only a sealed reference, and the
  stored session is sealed too.
- Signing out deletes the stored session, so a copy of the old cookie is signed out as well.
  A new sign-in replaces the browser's previous session.
- `POST <basePath>/backchannel-logout` (OIDC Back-Channel Logout 1.0), with a store only:
  the logout token is checked (signature, `iss`, `aud`, `iat`, `exp`, the logout event, a
  `sid` or `sub`, no `nonce`, `typ` logout+jwt when there is one), then the app's sessions
  from that auth-server session end; a token with only `sub` ends all of the person's
  sessions begun before it. 400 for a token that doesn't verify (`invalid_logout_token`).
- A refresh refused because another instance sharing the store refreshed first keeps the
  session that instance stored.
- Apps sharing a store are kept apart by their client ID.

### Service tokens

- `serviceToken({ scopes, resource })` in the core: a service's own access token (client
  credentials, a confidential client), kept until a minute before it expires (half its life
  if that's shorter), per scopes and API, with one request at a time.
- `dropServiceToken(token)` forgets one an API refused. `useServiceToken(client, options)`
  puts tokens on the requests of a fast-http-client client to the API's origin (that of
  `resource`, or `origins`) and nowhere else, and on a 401 gets a new one and sends the
  request once more.
- A refusal is `IdpError` with the code `service_token_failed`, and isn't kept.
- NestJS: inject `IDP` and call `serviceToken()`.

### Protecting an API

- `verifyAccessToken()` and `verifyBearer()` in the core: a JWT access token checked against
  the issuer's keys (signature, `typ` at+jwt, `iss`, `aud`, expiry), an opaque one by
  introspection (kept a minute at most), then the scopes a route needs.
- 401 and 403 with RFC 6750's `WWW-Authenticate` challenge (`tokenErrorResponse()`), 503
  when a token can't be checked at all.
- `nextidp/nestjs`: `IdpModule.forRoot()` and `forRootAsync()`, a guard on every route by
  default, `@Scopes()`, `@Public()`, `@CurrentToken()`. NestJS 11 (CommonJS) and 12 (ES
  modules).
- `nextidp/express`: `requireToken()` middleware and `tokenOf(req)`.
- `nextidp/next`: `withToken()` for route handlers.
- An API needs only `issuer` and `audience` (IDP_AUDIENCE), required and never taken from
  `resource`. A JWT access token must have `typ` at+jwt. An introspected token must name the
  audience too, unless `acceptOwnTokens` lets this client's own tokens through.
- Nothing from the HTTP client reaches an error or a log: a failed request keeps only its
  message, and the adapters log error codes.
- `resource` and `audience` are kept exactly as written: the auth server compares them as
  strings.
- Node 24 or later.

## 0.0.1

The name, reserved.
