# Next-Identity Server

**The identity server you run yourself.** OpenID Connect and OAuth 2.0 for your apps and APIs, on your own domain and your own database. People create one account and use it to sign in to every app you connect.

[![Release](https://img.shields.io/github/v/release/sajanv88/next-identity-server?label=release)](https://github.com/sajanv88/next-identity-server/releases/latest)
[![Checks and unit tests](https://img.shields.io/github/actions/workflow/status/sajanv88/next-identity-server/pr.yaml?event=pull_request&label=checks%20%2B%20unit%20tests)](https://github.com/sajanv88/next-identity-server/actions/workflows/pr.yaml)
[![End-to-end tests](https://img.shields.io/github/actions/workflow/status/sajanv88/next-identity-server/e2e.yaml?branch=main&label=e2e%20tests)](https://github.com/sajanv88/next-identity-server/actions/workflows/e2e.yaml)
[![Image](https://img.shields.io/github/actions/workflow/status/sajanv88/next-identity-server/main.yaml?branch=main&label=image)](https://github.com/sajanv88/next-identity-server/actions/workflows/main.yaml)
[![Docs](https://img.shields.io/github/actions/workflow/status/sajanv88/next-identity-server/pages.yaml?branch=main&label=docs)](https://sajanv88.github.io/next-identity-server/docs/)
[![License: MIT](https://img.shields.io/github/license/sajanv88/next-identity-server)](LICENSE)

**[Read the guide](https://sajanv88.github.io/next-identity-server/docs/)**: from `docker compose up` to a Helm release, step by step, with screenshots: the first admin, social sign-in, scopes and APIs, PKCE and client secrets, security, SMTP and Kubernetes. · [Website](https://sajanv88.github.io/next-identity-server/) · [Releases](https://github.com/sajanv88/next-identity-server/releases)

<p>
  <img src="apps/landing/src/content/docs/consent.webp" alt="The consent screen: Allow Sajan's Org CRM to use your account? with the scopes it asks for, an API scope among them, where you go back to, and Deny and Allow buttons." width="49%">
  <img src="apps/landing/src/content/docs/admin-clients.png" alt="The OIDC clients page: registered apps, public and confidential, with their client IDs and redirect URIs." width="49%">
</p>

## What you get

- **Sign-in:** sign-up with email confirmation, passwords, magic links and password reset
- **Social sign-in (optional):** Google, Microsoft, GitHub, and any OpenID Connect provider (Okta, Keycloak, Auth0…), each on when its keys are set
- **Two-factor authentication:** an authenticator app, with backup codes
- **My profile:** change the password, turn two-factor on or off, see where you're signed in and sign out one device or all of them
- **User management:** admins find people, disable or enable their accounts, sign them out everywhere (apps' tokens included), require or reset two-factor, change roles and delete accounts, with an email to the person and a history of every change
- **OpenID Connect:** the authorization code flow with PKCE, rotating refresh tokens, a consent screen, pushed authorization requests (PAR, RFC 9126), and an admin page to register apps
- **Your own APIs (optional):** JWT access tokens for each API (RFC 8707 resource indicators), API scopes, client credentials for services, back-channel logout, and a script that registers your apps from a file
- **SDKs:** [nextidp](packages/nextidp) for Node.js (Next.js, Express, Fastify, Hono, NestJS, edge runtimes) and [nextidp for Python](packages/nextidp-py) (FastAPI, Flask, the MCP Python SDK): sign-in, sessions, API tokens and MCP servers in one call each
- **Shared session:** one sign-in across your subdomains, for apps you trust
- **Bot protection (optional):** Cloudflare Turnstile on every form, checked on the server
- **Rate limits** on sign-in, sign-up, codes, tokens and every email, per client IP
- **Branded:** your name and logo on every page, in the emails (React Email, HTML and plain text) and in authenticator apps; light, dark or system, and six color themes
- **Observable (optional):** OpenTelemetry traces and metrics for every sign-in step, and browsers' web vitals
- **Shipped as** a multi-arch Docker image and a Helm chart, made for Argo CD

Built with Next.js 16, [Better Auth](https://www.better-auth.com), PostgreSQL 17 and Drizzle ORM, and the nuvui component library.

## Quick start

You need Docker, Node.js 26 and pnpm 12.

```sh
git clone https://github.com/sajanv88/next-identity-server.git && cd next-identity-server
pnpm install
cp .env.example .env      # set BETTER_AUTH_SECRET (openssl rand -base64 32) and SEED_ADMIN_PASSWORD
docker compose up -d      # PostgreSQL 17, on 127.0.0.1 only
pnpm db:migrate           # the tables
pnpm db:seed              # an admin, and the example app registered as a client
pnpm dev
```

| Address | What it is |
| --- | --- |
| <http://auth.localtest.me:3000> | The auth server. `*.localtest.me` always points to your own machine. |
| <http://app.localtest.me:3001> | The example app. In `.env`, set `EXAMPLE_CLIENT_ID` to the ID `db:seed` prints, and `EXAMPLE_SESSION_SECRET` to `openssl rand -base64 32`. |
| <http://localhost:3002> | The website and the guide (`apps/landing`). |

Emails are printed in the terminal in development, links included.

## Important settings

Every setting is an environment variable, checked at startup: a missing or wrong one stops the server with a message that names it. [.env.example](.env.example) lists them all; these are the ones to get right. In production (the image sets `NODE_ENV=production`) every URL must be https and email must go over SMTP.

| Setting | | What it is |
| --- | --- | --- |
| `BETTER_AUTH_URL` | config | The public origin, e.g. `https://auth.example.com`. It's also the OIDC issuer. |
| `BETTER_AUTH_SECRET` | **secret** | At least 32 random characters. Keep it the same for everything that uses the database (see [Deploy](#deploy)). |
| `DATABASE_URL` | **secret** | PostgreSQL 17, with TLS settings in the URL in production (`sslmode=verify-full`). |
| `TRUSTED_ORIGINS` | config | Every app origin that calls the server, comma-separated, exact, no wildcards. |
| `TRUSTED_PROXIES` | config | Your proxy's or ingress pods' addresses (IPs or CIDRs). Left empty, every request looks like it comes from the proxy, and everyone shares one rate limit. |
| `COOKIE_DOMAIN` | config | Optional: a parent domain, to share the session cookie with apps on its subdomains. |
| `EMAIL_PROVIDER`, `EMAIL_FROM` | config | `smtp` in production; `console` prints emails in development. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER` | config | Port 465 is TLS from the first byte; any other port must offer STARTTLS. The certificate is always verified. |
| `SMTP_PASSWORD` | **secret** | The SMTP password or API token. |
| `TWO_FACTOR_REQUIRED_FOR_ADMINS` | config | Optional: `true` makes every admin set up two-factor before anything else. Admins can require it of anyone on **/admin/users**. |
| `APP_NAME`, `LOGO_URL` | config | Optional: your product's name and a square logo (https), on every page and in the emails. |
| `EMAIL_LOGO_URL` | config | Optional: the logo in the emails when `LOGO_URL` is an SVG, which Gmail and Outlook don't show. A PNG, JPEG or GIF (https). |
| `PRIVACY_POLICY_URL`, `TERMS_OF_SERVICE_URL` | config | Optional: your privacy policy and terms of service (https), linked under the sign-in and sign-up forms. Each shows only when it's set. |
| `OAUTH_RESOURCES`, `OAUTH_API_SCOPES` | config | Optional: your APIs (e.g. `https://api.example.com`) and their scopes (e.g. `crm,booking`). An API's tokens can last less than the server's: `https://api.example.com access=5m refresh=8h`. |
| `MCP_CLIENT_HOSTS` | config | Optional: the hosts whose MCP clients may sign in with a Client ID Metadata Document, such as `claude.ai`; `*` for any public host. Empty, the default, turns it off. See [MCP clients](#mcp-clients). |
| `MANAGEMENT_API` | config | Optional: `true` serves the [management API](#management-api), for services that look people up, and ask to sign them out, disable or enable them, with their own token. Each change waits for an admin's approval. Off by default. |
| `MANAGEMENT_TOKEN_LIFETIME` | config | Optional: how long the management API's tokens last, `5m` by default (never longer than `ACCESS_TOKEN_LIFETIME`). |
| `CLIENT_REGISTRATION` | config | Optional: whether MCP clients may register themselves (Dynamic Client Registration), as Cursor does. `off`, the default; `token`, only with a registration token from **/admin/clients**; or `open`, anyone. Needs an API marked `mcp`. See [MCP clients](#mcp-clients). |
| `ACCESS_TOKEN_LIFETIME`, `ID_TOKEN_LIFETIME`, `REFRESH_TOKEN_LIFETIME` | config | Optional: how long tokens last, as `15m`, `8h` or `30d`. Access and ID tokens 10 minutes by default (1 minute to 24 hours), refresh tokens 30 days (1 hour to 365 days). |
| `GOOGLE_*`, `MICROSOFT_*`, `GITHUB_*`, `SSO_*` | config, **secret** | Optional: each sign-in provider is on when its client ID (config) and its `*_CLIENT_SECRET` (secret) are both set. |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | config, **secret** | Optional: Cloudflare Turnstile, both or neither. |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | config | Optional: an OpenTelemetry collector (OTLP over HTTP). No email addresses, passwords or tokens are recorded. |

## Connect an app

With an SDK, an app's whole side of sign-in is one call: the code flow with PKCE, an encrypted session cookie (or a store, with back-channel logout), refreshing tokens and signing out. Both packages have the same settings, routes and cookies.

| Language | Package | Install | Frameworks |
| --- | --- | --- | --- |
| Node.js 24+ | [`nextidp` on npm](https://www.npmjs.com/package/nextidp) ([README](packages/nextidp)) | `npm i nextidp` | Next.js, Express, Fastify, Hono, NestJS, Node's own server, edge runtimes |
| Python 3.11+ | [`nextidp` on PyPI](https://pypi.org/project/nextidp/) ([README](packages/nextidp-py)) | `pip install "nextidp[fastapi]"` | FastAPI, Flask, the MCP Python SDK |

```ts
// Next.js: src/auth.ts, then `export const { GET, POST } = auth.routes()` in src/app/auth/[...nextidp]/route.ts
import { idp } from "nextidp/next";
export const auth = idp(); // IDP_ISSUER, IDP_CLIENT_ID, IDP_APP_URL, IDP_SECRET
```

```python
# FastAPI: app.py
from fastapi import FastAPI
from nextidp.fastapi import Idp

idp = Idp()  # the same IDP_* settings
app = FastAPI(lifespan=idp.lifespan)
idp.install(app, sign_in=True)  # /auth/login, /auth/callback, /auth/logout
```

[apps/example-client](apps/example-client) (Next.js) and [apps/example-py](apps/example-py) (FastAPI) are working examples. Every app is registered first (step 1); without an SDK, any language connects with its own OIDC library:

1. Sign in as an admin, open **/admin/clients** and add the app with its redirect URI. A confidential client (an app with a server) gets a secret, shown once; a public one (a single-page or mobile app) uses PKCE alone.
2. Point the app's OIDC library at the issuer. Everything else comes from `/.well-known/openid-configuration`.
3. Use the authorization code flow with PKCE (S256), which every sign-in requires. Scopes: `openid`, `profile`, `email`, and `offline_access` for a refresh token.

The [guide](https://sajanv88.github.io/next-identity-server/docs/#pkce) walks through it by hand.

| Endpoint | What it's for |
| --- | --- |
| `GET /.well-known/openid-configuration` | Discovery: everything below, for your library |
| `GET /jwks` | The keys ID tokens and API tokens are signed with (RS256) |
| `GET /api/auth/oauth2/authorize` | Starts a sign-in |
| `POST /api/auth/oauth2/par` | Pushes a sign-in's parameters first (PAR) |
| `POST /api/auth/oauth2/token` | A code, a refresh token or client credentials for tokens; token exchange (RFC 8693) for clients whose policy allows it |
| `GET /api/auth/oauth2/userinfo` | The signed-in user's claims |
| `POST /api/auth/oauth2/revoke`, `/introspect` | Revokes a token; says whether one is active |
| `GET /api/auth/oauth2/end-session` | Signs the user out here too (RP-initiated logout), back to a registered post-logout address |
| `GET /api/health` | Liveness and startup probes; never touches the database |
| `GET /api/ready` | Readiness probe: 503 while the database doesn't answer |

### Tokens for your own APIs

1. List your APIs and their scopes in `OAUTH_RESOURCES` and `OAUTH_API_SCOPES`.
2. Declare the apps in a JSON file, like [clients.example.json](apps/auth-server/scripts/clients.example.json):
   - `web` apps sign people in. `firstParty` skips the consent screen; use it only for your own apps. `backchannelLogoutUri` (https) is told when someone's session ends, so signing out of one app signs them out of all of them.
   - `machine` clients are services that call an API as themselves, with client credentials.
3. Run `pnpm clients:provision <file>` with `PROVISION_ADMIN_EMAIL` set to an admin. It creates what's missing and updates the rest, never deletes, and prints each new secret once. Run it again whenever the file changes.
4. Apps add `resource=https://api.example.com` to the authorization or token request. The access token is then a JWT whose `aud` is that API, which verifies it against `/jwks`. An app gets tokens only for the APIs it's linked to.

### MCP clients

Agents such as Claude connect to an MCP server, and the MCP server trusts this server to sign the person in.

1. Mark the MCP server in `OAUTH_RESOURCES` with `mcp` after its URL, exactly as clients will name it: `https://mcp.example.com/mcp mcp`. Add the scopes its tools need to `OAUTH_API_SCOPES`.
2. Set `MCP_CLIENT_HOSTS` to the hosts whose clients you allow, for example `claude.ai` (Claude Code's [metadata document](https://claude.ai/oauth/claude-code-client-metadata) is there). `*` allows any public host.
3. A client then signs in with an https URL as its `client_id`, where its Client ID Metadata Document names it and its redirect URIs. This server fetches the document, checks it, and keeps the client.

Those clients always see the consent screen, which says your administrators didn't add them and names the host they're from. They get tokens only for the APIs marked `mcp`. On **/admin/clients** they're marked Discovered, and you can disable one there.

**Cursor doesn't use a metadata document.** It registers itself through Dynamic Client Registration, so Cursor users can connect only once `CLIENT_REGISTRATION` is on:

- `open`: any client may register, the way Cursor expects. The plugin limits it to 5 registrations a minute from one address.
- `token`: a client registers only with a registration token, sent as a Bearer token. Make one on **/admin/clients** with a name, how long it lasts and how many clients it may register; it's shown once, and only its hash is stored. Use it for clients that can send a token when they register; check that yours can before choosing it over `open`.

A registered client has no secret unless it asks for one, never skips the consent screen (which says it registered itself), gets tokens only for the APIs marked `mcp`, and can't use client credentials. A registration that names any other API is refused. Cursor registers again each time it reconnects, so a registered client that nobody has signed in with (no consent, no token) is deleted after 7 days. On **/admin/clients** they're marked Registered, and you can disable one there.

### Management API

A product built on this server can manage accounts from its own screens: its operators look someone up, and ask to sign them out everywhere, disable them (until a date, or until enabled) or enable them again. A service does it with its own token, and **nothing it asks for happens until an admin approves it** on **/admin/requests**. A leaked service secret can then file requests, but it can't change anyone's account.

Turn it on with `MANAGEMENT_API=true`. It's then an API like those in `OAUTH_RESOURCES`, at `<BETTER_AUTH_URL>/api/auth/management`, with two scopes:

| Scope | Lets the service |
| --- | --- |
| `management:users.read` | Look an account up |
| `management:users.manage` | Ask to sign it out, disable it or enable it, and see how its requests went |

Give a machine client the API and the scopes it needs, on **/admin/clients** or in the provisioning file:

```json
{
  "type": "machine",
  "name": "Operator console",
  "scopes": ["management:users.read", "management:users.manage"],
  "resources": ["https://auth.example.com/api/auth/management"]
}
```

The service asks for a token with client credentials, `resource=https://auth.example.com/api/auth/management` and the scopes. Its tokens last 5 minutes (`MANAGEMENT_TOKEN_LIFETIME`). Then it calls:

| Call | Body or query | Scope | Answer |
| --- | --- | --- | --- |
| `GET /api/auth/management/users` | `?email=` or `?id=` | read | 200 `{ "user" }`, at once |
| `POST /api/auth/management/users/sign-out` | `{ "userId" }` | manage | 202 `{ "request" }` |
| `POST /api/auth/management/users/disable` | `{ "userId", "until"?, "reason"? }` | manage | 202 `{ "request" }` |
| `POST /api/auth/management/users/enable` | `{ "userId" }` | manage | 202 `{ "request" }` |
| `GET /api/auth/management/requests/<id>` | | manage | 200 `{ "request" }` |
| `GET /api/auth/management/requests` | `?status=`, `?userId=`, `?since=`, `?page=` | manage | 200 `{ "requests", page, pageCount, total }` |

A lookup answers `{ "user": { id, email, name, emailVerified, status, disabledUntil, twoFactorEnabled, createdAt, lastActiveAt } }`; `status` is `active`, `disabled` or `unconfirmed`.

A change answers 202 with `{ "request": { id, action, userId, status, until, note, problem, createdAt, expiresAt, decidedAt } }`. `status` starts `pending`, and becomes `approved` (done), `denied`, `expired` (nobody decided within 7 days) or `failed` (approved, but something had changed, which `problem` names). The service checks back at `/requests/<id>`, or lists its own at `/requests`, newest first, 50 a page: `since` (ISO 8601) keeps those decided or expired since then, for a job that syncs them. `note` is what the deciding admin wrote. `nextidp` does all of this for you, in Node (`nextidp/management`, with a NestJS provider) and Python (`nextidp.management`). Asking again for the same change on the same account, while one is waiting, returns the same request.

- Every admin who can sign in is emailed when a request arrives: what the service asked, its reason, how many wait, and a link to **/admin/requests**. A service's next requests within 5 minutes send no second email, since they're on the same screen, so one filing many at once sends one.
- On **/admin/requests**, an admin sees what's waiting, oldest first, with the service's name and reason, and approves or denies each one. The navigation shows how many are waiting, and a person's page says when a request about them is.
- Approving does what the Users screen does, with that admin's session. Disabling ends the account's sessions and revokes the tokens its apps hold, like signing it out. The person is emailed when they're disabled and enabled, and their history on **/admin/users** shows the admin who approved, "approving a service's request". `until` is an ISO 8601 time within the next year; without it the account stays disabled until it's enabled. `reason` is for your admins, never shown to the person.
- A service may only ask to enable an account that a service's request disabled (409 `disabled_by_admin` otherwise): a disable an admin made on the admin pages stays until an admin lifts it there. An account that isn't disabled answers 409 `not_disabled`.
- Only a service's own token is accepted. No sign-in can ask for the management scopes or the API: authorize, PAR, consent, registration and every grant but client credentials refuse them, so a person never holds such a token. Provisioning refuses them for web clients and in token-exchange rules.
- Admin accounts are refused (403 `admin_account`): admins are managed on this server's admin pages, by another admin.
- A service has at most 100 requests waiting (429 `too_many_pending`). Errors are OAuth's: 401 `invalid_token` or 403 `insufficient_scope` with a `WWW-Authenticate` challenge naming the scope, 400 `invalid_request`, 404 `not_found`. At most 60 calls a minute from one address.

### Token exchange: an MCP server calling your APIs

An MCP server mustn't pass the token it was sent on to another API. With token exchange (RFC 8693) it trades that token for one meant for the API it calls, acting for the same person. It needs a client of its own, in the provisioning file, with a policy saying what it may exchange:

```json
{
  "type": "machine",
  "name": "MCP server",
  "scopes": ["crm:read"],
  "resources": ["https://api.example.com"],
  "tokenExchange": [
    { "from": "https://mcp.example.com/mcp", "to": ["https://api.example.com"], "scopes": ["crm:read"] }
  ]
}
```

`from` is the MCP server's own API, `to` the APIs it may get tokens for (each must also be in `resources`), and `scopes` the most it may pass on. A client without a policy can't exchange anything. The MCP server then asks the token endpoint with its own credentials:

```sh
curl -X POST https://auth.example.com/api/auth/oauth2/token \
  -u "$CLIENT_ID:$CLIENT_SECRET" \
  -d grant_type=urn:ietf:params:oauth:grant-type:token-exchange \
  -d subject_token="$TOKEN_IT_WAS_SENT" \
  -d subject_token_type=urn:ietf:params:oauth:token-type:access_token \
  -d resource=https://api.example.com
```

The new token is the person's, for that API only. Its scopes are those of the original that the policy allows (or fewer, with `scope`), and its `act` claim names the MCP server, nested when a token passes through several clients, three at most. It comes without a refresh token or an ID token, and it lasts the API's own lifetime (`access=` in `OAUTH_RESOURCES`, else `ACCESS_TOKEN_LIFETIME`), not what's left of the original: give the APIs you exchange tokens for a short `access=`. It belongs to the person's session, so introspection says it's inactive once they sign out; an API that checks JWTs itself accepts it until it expires, as with any access token. On **/admin/clients** a client with a policy is marked Token exchange.

An MCP server built with [nextidp](packages/nextidp) publishes its protected resource metadata, answers with the challenges MCP clients follow, and exchanges tokens with `exchangeToken()`; [apps/example-mcp](apps/example-mcp) is one, with an orders API beside it. In Python, [nextidp for Python](packages/nextidp-py) does the same for the MCP Python SDK, FastAPI and Flask, with `exchange_token()`.

Apps on the same parent domain can read the shared session cookie instead of using OIDC. Only do that for apps you fully trust: every subdomain receives the cookie.

## Deploy

The [guide](https://sajanv88.github.io/next-identity-server/docs/#kubernetes) has every step; in short:

1. Create a Secret in your namespace with `BETTER_AUTH_SECRET`, `DATABASE_URL` and `SMTP_PASSWORD` (and each configured provider's or Turnstile's secret). The chart reads it, by the name in `existingSecret`, and never creates it.
2. Write a values file with your domain, ingress and `config` (the settings above that aren't secrets). [values.yaml](charts/auth-server/values.yaml) explains each one, and [values-production.yaml](charts/auth-server/values-production.yaml) is a starting point.
3. Install the chart at the latest release's version (the badge above), or sync it with Argo CD:

   ```sh
   helm install auth-server oci://ghcr.io/sajanv88/charts/auth-server --version 1.1.5 -n auth -f values.auth.yaml
   ```

   With Argo CD, the database migrations run as a PreSync Job before each rollout; with plain Helm, run them before an upgrade that changes the schema.
4. Sign up, then make yourself an admin: `update users set role = 'admin' where email = 'you@example.com';`

Keep `BETTER_AUTH_SECRET` the same for everything that uses the database: it encrypts the token-signing key stored there, and with another secret apps can't get tokens (the token endpoint answers 500). To change it, also delete the rows of the `jwks` table; a new key is made, and apps verify against it from `/jwks`.

## Releases

| What | Where |
| --- | --- |
| The image of every commit on `main` | `ghcr.io/sajanv88/auth-server:sha-<short-sha>` and `:main` |
| A release `vX.Y.Z` | `ghcr.io/sajanv88/auth-server:vX.Y.Z` and `:latest`, the same image retagged, with provenance and an SBOM |
| Its Helm chart | `oci://ghcr.io/sajanv88/charts/auth-server`, version `X.Y.Z` |
| nextidp for Node.js, `nextidp-vX.Y.Z` | [`nextidp` on npm](https://www.npmjs.com/package/nextidp), with provenance |
| nextidp for Python, `nextidp-py-vX.Y.Z` | [`nextidp` on PyPI](https://pypi.org/project/nextidp/), with attestations |

The image and the chart are public, for linux/amd64 and linux/arm64. Each [GitHub Release](https://github.com/sajanv88/next-identity-server/releases) carries the chart, the image digest and the SBOM.

## Tests

| Suite | What it covers | Runs |
| --- | --- | --- |
| Unit and integration, 310 tests (Vitest) | The real Better Auth configuration over HTTP against an in-memory Postgres (PGlite): sign-in, two-factor, consent, OIDC flows, API tokens, PAR, the admin's clients, emails, the database queries, and the example app | Every pull request |
| End to end, 38 scenarios (Playwright, BDD) | Sign-up, sign-in, password reset, account security, two-factor and OIDC with the example app, in Chromium against the running apps | Every second day, and by hand |
| Checks | Biome, stylelint, TypeScript, the build, a Docker image with a health check, and the Helm chart (lint and kubeconform) | Every pull request |

```sh
pnpm typecheck && pnpm lint && pnpm test && pnpm build
pnpm test:e2e             # needs a database, a seeded admin and EXAMPLE_CLIENT_ID; see apps/tests
```

## Project layout

```
apps/auth-server       the server (Next.js 16): routes in src/app, one folder per feature in src/features
apps/example-client    a demo app that signs in with it (shared cookie, and OIDC through nextidp)
apps/example-py        a demo FastAPI app on nextidp for Python
apps/example-mcp       a demo MCP server on nextidp, with an orders API
apps/landing           the website and the guide, a static export on GitHub Pages
apps/tests             the end-to-end scenarios
packages/db            the schema, migrations and queries (Drizzle ORM)
packages/nextidp       nextidp for Node.js, on npm
packages/nextidp-py    nextidp for Python, on PyPI
charts/auth-server     the Helm chart
```

## License

[MIT](LICENSE)

## Author

Made by **[@sajanv88](https://github.com/sajanv88)** · [sajankumarv.com](https://sajankumarv.com)
