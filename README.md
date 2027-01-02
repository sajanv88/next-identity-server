# Next-Identity Server

**The identity server you run yourself.** OpenID Connect and OAuth 2.0 for your apps and APIs, on your own domain and your own database. People create one account and use it to sign in to every app you connect.

[![Release](https://img.shields.io/github/v/release/sajanv88/next-identity-server?label=release)](https://github.com/sajanv88/next-identity-server/releases/latest)
[![Checks and unit tests](https://img.shields.io/github/actions/workflow/status/sajanv88/next-identity-server/pr.yaml?event=pull_request&label=checks%20%2B%20unit%20tests)](https://github.com/sajanv88/next-identity-server/actions/workflows/pr.yaml)
[![End-to-end tests](https://img.shields.io/github/actions/workflow/status/sajanv88/next-identity-server/e2e.yaml?branch=main&label=e2e%20tests)](https://github.com/sajanv88/next-identity-server/actions/workflows/e2e.yaml)
[![Image](https://img.shields.io/github/actions/workflow/status/sajanv88/next-identity-server/main.yaml?branch=main&label=image)](https://github.com/sajanv88/next-identity-server/actions/workflows/main.yaml)
[![Docs](https://img.shields.io/github/actions/workflow/status/sajanv88/next-identity-server/landing.yaml?branch=main&label=docs)](https://nextidp.dev/docs/)
[![License: MIT](https://img.shields.io/github/license/sajanv88/next-identity-server)](LICENSE)

**[Read the guide](https://nextidp.dev/docs/)**, from `docker compose up` to a Helm release, with screenshots of every step · [Website](https://nextidp.dev/) · [Releases](https://github.com/sajanv88/next-identity-server/releases)

<p>
  <img src="apps/landing/src/content/docs/consent.webp" alt="The consent screen: Allow Sajan's Org CRM to use your account? with the scopes it asks for, an API scope among them, where you go back to, and Deny and Allow buttons." width="49%">
  <img src="apps/landing/src/content/docs/admin-sso.png" alt="The Single sign-on page: Globex over SAML, its domain not verified yet, and Acme over OpenID Connect, with 3 accounts, required." width="49%">
</p>

### Watch: MCP server auth with OAuth and scopes

Claude Code signs in to an MCP server through Next-Identity Server, with OAuth and scopes instead of API keys.

[![MCP server auth with OAuth and scopes: Claude Code demo, no API keys](https://img.youtube.com/vi/u8mtXuGNKWc/maxresdefault.jpg)](https://youtu.be/u8mtXuGNKWc)

## In production

- **[Strolio](https://strolio.eu)**: invoicing and payment links for freelancers and small businesses in the Netherlands, with Peppol e-invoicing. Its customers sign up and sign in through Next-Identity Server.
- **[AAYV](https://aayv.dev)**: AI code review for GitHub pull requests. Teams sign in through Next-Identity Server, and the Pro plan adds company sign-in with Okta, Entra ID, Google Workspace or any SAML or OpenID Connect provider, with two-factor.

Running it in production? Open a pull request that adds your product here.

## What you get

**For the people signing in**
- Sign-up with email confirmation, passwords, magic links and password reset
- Two-factor authentication with an authenticator app, and backup codes
- Passkeys: sign in with a fingerprint, face or PIN instead of a password
- Sign-in with Google, Microsoft, GitHub or any OpenID Connect provider
- Single sign-on for companies: each signs its people in through its own identity provider (Okta, Entra ID, Google Workspace, Keycloak), over SAML or OpenID Connect
- A profile page to change the password, manage two-factor and passkeys, and sign out of any device

**For your apps and APIs**
- OpenID Connect: the code flow with PKCE, rotating refresh tokens, consent, pushed authorization requests and logout
- JWT access tokens for your own APIs, client credentials for services, and token exchange for MCP servers
- MCP clients such as Claude and Cursor, signing in through Client ID Metadata Documents or registering themselves
- SDKs: [nextidp](packages/nextidp) for Node.js, [nextidp for Python](packages/nextidp-py), [nextidp for .NET](packages/nextidp-dotnet) and [nextidp for Go](packages/nextidp-go), where sign-in, sessions and API tokens are one call each, and a sign-in link can ask for the person's language (`ui_locales`)

**For your admins**
- One admin area: an overview of every part, and a sidebar to each
- Users: disable, sign out everywhere, require or reset two-factor, change roles, delete, with a history of every change
- Apps (OIDC clients) and companies' identity providers, each on its own page, with who has access to each app and a Remove access button
- An activity log: sign-ins, failed sign-ins, consent and tokens, filtered by person, app and outcome, and exported to Excel
- Trusted origins: add the app origins that may call the server, beside the deployment's
- A management API for your own products, where every change waits for an admin's approval
- Webhooks: your services told when accounts, sign-ins, apps and trusted origins change, each event signed with the server's keys and retried until it's delivered
- Organizations, for a product whose customers are companies: it creates them through an API, each proves its email domains with DNS, its own IT admin connects their company sign-in through a one-time setup link, and their Okta or Entra ID can create and turn off accounts over SCIM

**For running it**
- One Docker image (amd64 and arm64) and a Helm chart, made for Argo CD
- Every setting checked at startup, with a message that names what's wrong
- Rate limits, optional Cloudflare Turnstile, and optional OpenTelemetry traces and metrics
- Your name and logo on every page and email, light and dark, six color themes
- The sign-in pages, profile and emails in English, Dutch and Tamil: admins choose which are on, apps ask with `ui_locales`, and people pick in a menu

Built with Next.js 16, [Better Auth](https://www.better-auth.com), PostgreSQL 17 and Drizzle ORM, and the nuvui component library.

## Quick start

You need Docker, Node.js 26 and pnpm 12.

```sh
git clone https://github.com/sajanv88/next-identity-server.git && cd next-identity-server
pnpm install
cp .env.example .env      # set BETTER_AUTH_SECRET (openssl rand -base64 32) and SEED_ADMIN_PASSWORD
docker compose up -d      # PostgreSQL 17, on 127.0.0.1 only
pnpm db:migrate
pnpm db:seed              # an admin, and the example app registered as a client
pnpm dev
```

| Address | What it is |
| --- | --- |
| <http://auth.localtest.me:3000> | The auth server. `*.localtest.me` always points to your own machine. |
| <http://app.localtest.me:3001> | The example app. Set `EXAMPLE_CLIENT_ID` in `.env` to the ID `db:seed` prints. |
| <http://localhost:3002> | The website and the guide. |

In development, emails are printed in the terminal, links included.

To try passkeys locally, the server needs https: browsers allow them only on https pages and on `localhost`. Set `PASSKEYS=true` and `BETTER_AUTH_URL=https://auth.localtest.me:3000` in `.env`, make a certificate for that name with the mkcert that Next.js installs the first time you run it with `--experimental-https`, and start the server with it:

```powershell
& "$env:LOCALAPPDATA\mkcert\mkcert-v1.4.4-windows-amd64.exe" -key-file apps/auth-server/certificates/auth.localtest.me-key.pem -cert-file apps/auth-server/certificates/auth.localtest.me.pem auth.localtest.me localhost 127.0.0.1
pnpm dev --filter=auth-server -- --experimental-https --experimental-https-key certificates/auth.localtest.me-key.pem --experimental-https-cert certificates/auth.localtest.me.pem
```

On macOS the same binary is `~/Library/Caches/mkcert/mkcert-v1.4.4-darwin-arm64` (or `-amd64`), on Linux `~/.cache/mkcert/mkcert-v1.4.4-linux-amd64`. Next's own `--experimental-https` certificate names only `localhost`, and browsers refuse passkeys on a page with a certificate warning.

## Connect an app

Register the app on **/admin/clients** first. Then an SDK does the rest in one call: the code flow with PKCE, the session cookie, refreshing tokens and signing out.

| Language | Package | Frameworks |
| --- | --- | --- |
| Node.js 24+ | [`nextidp`](https://www.npmjs.com/package/nextidp) ([README](packages/nextidp)) | Next.js, Express, Fastify, Hono, NestJS, Node's own server, edge runtimes |
| Python 3.11+ | [`nextidp`](https://pypi.org/project/nextidp/) ([README](packages/nextidp-py)) | FastAPI, Flask, the MCP Python SDK |
| .NET 10+ | [`NextIdp.AspNetCore`](https://www.nuget.org/packages/NextIdp.AspNetCore) ([README](packages/nextidp-dotnet)) | ASP.NET Core, Razor Pages, Blazor, gRPC, the MCP C# SDK |
| Go 1.26+ | [`nextidp-go`](https://pkg.go.dev/github.com/sajanv88/next-identity-server/packages/nextidp-go) ([README](packages/nextidp-go)) | chi, `net/http`, Fiber v3, gRPC, the MCP Go SDK |

```ts
// Next.js: src/auth.ts, then `export const { GET, POST } = auth.routes()` in src/app/auth/[...nextidp]/route.ts
import { idp } from "nextidp/next";
export const auth = idp(); // IDP_ISSUER, IDP_CLIENT_ID, IDP_APP_URL, IDP_SECRET
```

```python
# FastAPI
from fastapi import FastAPI
from nextidp.fastapi import Idp

idp = Idp()  # the same IDP_* settings
app = FastAPI(lifespan=idp.lifespan)
idp.install(app, sign_in=True)  # /auth/login, /auth/callback, /auth/logout
```

Without an SDK, any OpenID Connect library works: point it at the issuer (your `BETTER_AUTH_URL`) and use the code flow with PKCE (S256). Everything else comes from `/.well-known/openid-configuration`. [apps/example-client](apps/example-client), [apps/example-py](apps/example-py) and [apps/example-dotnet](apps/example-dotnet) are working examples.

## Going further

| | Where |
| --- | --- |
| **Your own APIs**: tokens for an API, its scopes, services with client credentials, and registering apps from a file | [Guide: your APIs](https://nextidp.dev/docs/#resources) |
| **MCP clients**: Claude, Cursor and other agents signing in to your MCP servers | [Guide: MCP clients](https://nextidp.dev/docs/#resources-mcp) · [token exchange](#token-exchange) |
| **Single sign-on**: a company's people signing in through its identity provider | [Guide: single sign-on](https://nextidp.dev/docs/#sso) |
| **Social sign-in**: Google, Microsoft, GitHub or your own provider | [Guide: social sign-in](https://nextidp.dev/docs/#social) |
| **Organizations and directory sync**: a platform's customer companies, their setup links, policies and SCIM | [Guide: organizations](https://nextidp.dev/docs/organizations/) · [reference](#management-api) |
| **Passkeys**: turning them on, and what protects them | [Guide: passkeys](https://nextidp.dev/docs/#security-passkeys) |
| **Who has access, and the activity log** | [Guide: access and activity](https://nextidp.dev/docs/#security-activity) |
| **Webhooks**: the events, what each carries, and receiving them with nextidp | [Guide: webhooks](https://nextidp.dev/docs/webhooks/) |
| **The management API**: your products managing accounts, with an admin's approval | [Guide](https://nextidp.dev/docs/#security-management) · [reference](#management-api) |
| **Security**: what's on by default and what's yours to set | [Guide: security](https://nextidp.dev/docs/#security) |

## Settings

Every setting is an environment variable, checked at startup. [.env.example](.env.example) lists them all, and [values.yaml](charts/auth-server/values.yaml) explains each for the chart. In production (the image sets `NODE_ENV=production`) every URL must be https and email must go over SMTP. These are the ones to get right:

| Setting | What it is |
| --- | --- |
| `BETTER_AUTH_URL` | The public origin, such as `https://auth.example.com`. It's also the OIDC issuer. |
| `BETTER_AUTH_SECRET` | **Secret.** At least 32 random characters, the same everywhere the database is used. |
| `DATABASE_URL` | **Secret.** PostgreSQL 17, with `sslmode=verify-full` in production. |
| `TRUSTED_ORIGINS` | Every app origin that calls the server, comma-separated. Admins can add more on **/admin/origins**. |
| `TRUSTED_PROXIES` | Your proxy's or ingress pods' addresses. Left empty, everyone shares one rate limit. |
| `EMAIL_PROVIDER`, `EMAIL_FROM`, `SMTP_*` | `smtp` in production, always with TLS; `console` prints emails in development. |

The optional ones are [below](#all-settings).

## Deploy

**On your own server in under 50 seconds:** Next-Identity Server is in the marketplace of [ServerOS](https://serveros.com/), the panel for running your own Linux servers. Deploy it from there in one click.

**On Kubernetes:**

1. Create a Secret with `BETTER_AUTH_SECRET`, `DATABASE_URL` and `SMTP_PASSWORD` (and any provider's or Turnstile's secret). The chart only reads it, by the name in `existingSecret`.
2. Write a values file with your domain, ingress and settings. [values-production.yaml](charts/auth-server/values-production.yaml) is a starting point.
3. Install the chart at the [latest release's](https://github.com/sajanv88/next-identity-server/releases/latest) version, or sync it with Argo CD, which runs the database migrations before each rollout:

   ```sh
   helm install auth-server oci://ghcr.io/sajanv88/charts/auth-server --version <version> -n auth -f values.auth.yaml
   ```
4. Sign up, then make yourself an admin: `update users set role = 'admin' where email = 'you@example.com';`

The [guide](https://nextidp.dev/docs/#kubernetes) has every step.

## Releases

| What | Where |
| --- | --- |
| The server, `vX.Y.Z` | `ghcr.io/sajanv88/auth-server:vX.Y.Z` and `:latest`, with provenance and an SBOM. Every commit on `main` is also `:sha-<short-sha>` and `:main`. |
| Its Helm chart | `oci://ghcr.io/sajanv88/charts/auth-server`, version `X.Y.Z` |
| nextidp for Node.js | [npm](https://www.npmjs.com/package/nextidp), with provenance |
| nextidp for Python | [PyPI](https://pypi.org/project/nextidp/), with attestations |
| nextidp for .NET | [NuGet](https://www.nuget.org/packages/NextIdp.AspNetCore), with trusted publishing |
| nextidp for Go | A tag, `packages/nextidp-go/vX.Y.Z`, served by the Go proxy ([pkg.go.dev](https://pkg.go.dev/github.com/sajanv88/next-identity-server/packages/nextidp-go)) |

## Questions, bugs and ideas

- **A question**, such as how to set something up or whether it fits your case: ask in [Q&A](https://github.com/sajanv88/next-identity-server/discussions/categories/q-a).
- **An idea** you'd like others to back: share it in [Ideas](https://github.com/sajanv88/next-identity-server/discussions/categories/ideas). The ones people want become issues. To vote on something the maintainers ask about, see [Polls](https://github.com/sajanv88/next-identity-server/discussions/categories/polls).
- **Something you built** with it: show it in [Show and tell](https://github.com/sajanv88/next-identity-server/discussions/categories/show-and-tell).
- **A bug, a feature request or a fix to the docs:** [open an issue](https://github.com/sajanv88/next-identity-server/issues/new/choose). The form asks for what a maintainer needs to act on it: which part (the server, an SDK, the chart or the docs), the version, how it runs and the steps to reproduce. Never paste a secret, a token or a `DATABASE_URL`; replace it with `<redacted>`.
- **A security problem:** don't open an issue. Report it privately, as [SECURITY.md](SECURITY.md) describes.

## Development

Want to contribute? Read [CONTRIBUTING.md](CONTRIBUTING.md) first.

```sh
pnpm typecheck && pnpm lint && pnpm test && pnpm build
pnpm test:e2e    # Playwright against the running apps; see apps/tests
```

Unit and integration tests run the real auth configuration over HTTP against an in-memory Postgres on every pull request. The end-to-end suite drives the apps in Chromium, Keycloak included for single sign-on, every second day.

```
apps/auth-server         the server: routes in src/app, one folder per feature in src/features
apps/example-client      a demo Next.js app that signs in with it
apps/example-py          a demo FastAPI app on nextidp for Python
apps/example-dotnet      a demo ASP.NET Core app on nextidp for .NET
apps/example-go          demo chi and Fiber apps on nextidp for Go
apps/example-mcp         a demo MCP server, with an orders API
apps/landing             the website and the guide
apps/tests               the end-to-end scenarios
packages/db              the schema, migrations and queries
packages/nextidp         nextidp for Node.js
packages/nextidp-py      nextidp for Python
packages/nextidp-dotnet  nextidp for .NET
packages/nextidp-go      nextidp for Go
charts/auth-server       the Helm chart
```

## Reference

<details>
<summary><strong id="all-settings">All settings</strong></summary>

| Setting | | What it is |
| --- | --- | --- |
| `BETTER_AUTH_URL` | config | The public origin, e.g. `https://auth.example.com`. It's also the OIDC issuer. |
| `BETTER_AUTH_SECRET` | **secret** | At least 32 random characters. It encrypts the token-signing key in the database: with another secret, apps can't get tokens. To change it, also delete the rows of the `jwks` table. |
| `DATABASE_URL` | **secret** | PostgreSQL 17, with TLS settings in the URL in production (`sslmode=verify-full`). |
| `TRUSTED_ORIGINS` | config | Every app origin that calls the server, comma-separated, exact, no wildcards. Admins add more on **/admin/origins**, and can't remove these there. |
| `TRUSTED_PROXIES` | config | Your proxy's or ingress pods' addresses (IPs or CIDRs). Left empty, every request looks like it comes from the proxy. |
| `COOKIE_DOMAIN` | config | A parent domain, to share the session cookie with apps on its subdomains. Only for apps you fully trust: every subdomain receives it. |
| `EMAIL_PROVIDER`, `EMAIL_FROM` | config | `smtp` in production; `console` prints emails in development. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER` | config | Port 465 is TLS from the first byte; any other port must offer STARTTLS. The certificate is always verified. |
| `SMTP_PASSWORD` | **secret** | The SMTP password or API token. |
| `TWO_FACTOR_REQUIRED_FOR_ADMINS` | config | `true` makes every admin set up two-factor before anything else. |
| `ACCOUNT_PICKER` | config | `true` lets a browser keep up to five accounts signed in, switched between in the top bar, and shows an account picker when an app asks for one (`prompt=select_account`). Sign out then signs out of all of them. Off, one account per browser, and such a request is refused. |
| `PASSKEYS`, `PASSKEY_RP_ID` | config | `true` lets people add passkeys on My profile and sign in with them. Passkeys are tied to the host of `BETTER_AUTH_URL` (or `PASSKEY_RP_ID`, a parent domain of it), so changing it later stops every passkey working. |
| `SCIM` | config | `true` serves directory sync (SCIM 2.0) at `/api/auth/scim/v2` for organizations' identity providers. Needs `ORGANIZATION_API=true`. |
| `SCIM_TOKEN_SECRET` | **secret** | With `SCIM=true`: at least 32 random characters, not `BETTER_AUTH_SECRET`. It keys the stored digests of the directories' tokens, so changing it stops every token working. |
| `ACTIVITY_RETENTION_DAYS` | config | How many days the activity log on **/admin/activity** keeps events, 1 to 365; 90 by default. Older ones are deleted every hour. |
| `LOCALES`, `DEFAULT_LOCALE` | config | The languages people may see, of those shipped (`en`, `nl`, `ta`), and the default; English only by default. Admins change them on **/admin/languages**. |
| `APP_NAME`, `LOGO_URL` | config | Your product's name and a square logo (https), on every page and in the emails. |
| `EMAIL_LOGO_URL` | config | The logo in the emails when `LOGO_URL` is an SVG, which Gmail and Outlook don't show. |
| `PRIVACY_POLICY_URL`, `TERMS_OF_SERVICE_URL` | config | Linked under the sign-in and sign-up forms, each when it's set. |
| `OAUTH_RESOURCES`, `OAUTH_API_SCOPES` | config | Your APIs and their scopes. An API's tokens can last less than the server's: `https://api.example.com access=5m refresh=8h`. `mcp` after a URL marks an MCP server. |
| `MCP_CLIENT_HOSTS` | config | The hosts whose MCP clients may sign in with a Client ID Metadata Document, such as `claude.ai`; `*` for any public host. |
| `CLIENT_REGISTRATION` | config | Whether MCP clients may register themselves, as Cursor does: `off` (the default), `token` (with a registration token from **/admin/clients**) or `open`. |
| `MANAGEMENT_API`, `MANAGEMENT_TOKEN_LIFETIME` | config | `true` serves the [management API](#management-api); its tokens last `5m` by default. |
| `ORGANIZATION_API` | config | `true` serves the [organization API](#management-api) for a platform whose customers are companies. Needs `MANAGEMENT_API=true`; admins choose which service is the platform on **/admin/organizations**. |
| `ACCESS_TOKEN_LIFETIME`, `ID_TOKEN_LIFETIME`, `REFRESH_TOKEN_LIFETIME` | config | As `15m`, `8h` or `30d`. Access and ID tokens 10 minutes by default, refresh tokens 30 days. |
| `GOOGLE_*`, `MICROSOFT_*`, `GITHUB_*`, `SSO_*` | config, **secret** | Each sign-in button is on when its client ID and its `*_CLIENT_SECRET` are both set. Register `<BETTER_AUTH_URL>/api/auth/callback/<google, microsoft, github or sso>` with the provider. Companies' identity providers aren't settings: admins add them on **/admin/sso**. |
| `MICROSOFT_TENANT_ID` | config | `common` (the default), `organizations`, `consumers` or your tenant's ID. A work account's email is trusted only from that one tenant, or when the app registration adds the `xms_edov` claim. |
| `SSO_NAME`, `SSO_DISCOVERY_URL` | config | One more OpenID Connect provider (Okta, Keycloak, Auth0): the button says "Continue with `SSO_NAME`". All four `SSO_*` settings, or none. |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | config, **secret** | Cloudflare Turnstile, both or neither. |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | config | An OpenTelemetry collector. No email addresses, passwords or tokens are recorded. |
| `PROVISION_ADMIN_EMAIL` | script | The admin `pnpm clients:provision <file>` acts as, to create the clients a file declares ([example](apps/auth-server/scripts/clients.example.json)). |
| `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD` | script, local | The admin `pnpm db:seed` creates (a password of 12 characters or more). The seed refuses to run in production. |

The `EXAMPLE_*` settings in [.env.example](.env.example) are only for the example apps.

</details>

<details>
<summary><strong>Endpoints</strong></summary>

| Endpoint | What it's for |
| --- | --- |
| `GET /.well-known/openid-configuration` | Discovery: everything below, for your library |
| `GET /jwks` | The keys ID tokens and API tokens are signed with (RS256) |
| `GET /api/auth/oauth2/authorize` | Starts a sign-in |
| `POST /api/auth/oauth2/par` | Pushes a sign-in's parameters first (PAR, RFC 9126) |
| `POST /api/auth/oauth2/token` | A code, a refresh token or client credentials for tokens; token exchange (RFC 8693) |
| `GET /api/auth/oauth2/userinfo` | The signed-in user's claims |
| `POST /api/auth/oauth2/revoke`, `/introspect` | Revokes a token; says whether one is active |
| `POST /api/auth/oauth2/register` | Dynamic client registration (RFC 7591), unless `CLIENT_REGISTRATION` is `off` |
| `GET /api/auth/oauth2/end-session` | Signs the user out here too, back to a registered post-logout address |
| `/api/auth/management/*` | The [management API](#management-api), with `MANAGEMENT_API=true`; the organization API under `/organizations` |
| `/api/auth/scim/v2/*` | Directory sync (SCIM 2.0), with `SCIM=true`, for an organization's identity provider |
| `GET /api/health` | Liveness and startup probes; never touches the database |
| `GET /api/ready` | Readiness probe: 503 while the database doesn't answer |

</details>

<details>
<summary><strong id="management-api">The management API</strong></summary>

A product built on this server manages accounts from its own screens with its own token: it looks someone up, and asks to sign them out everywhere, disable them or enable them again. **Nothing it asks for happens until an admin approves it** on **/admin/requests**, so a leaked service secret can file requests but can't change anyone's account. `nextidp` has a client for it in Node (`nextidp/management`), Python (`nextidp.management`), .NET (`AddManagement()`) and Go (`management`).

Turn it on with `MANAGEMENT_API=true`, then give a machine client the API (`<BETTER_AUTH_URL>/api/auth/management`) and its scopes, `management:users.read` to look up and `management:users.manage` to ask and check:

```json
{
  "type": "machine",
  "name": "Operator console",
  "scopes": ["management:users.read", "management:users.manage"],
  "resources": ["https://auth.example.com/api/auth/management"]
}
```

| Call | Body or query | Scope | Answer |
| --- | --- | --- | --- |
| `GET /api/auth/management/users` | `?email=` or `?id=` | read | 200 `{ "user" }`, at once |
| `POST /api/auth/management/users/sign-out` | `{ "userId" }` | manage | 202 `{ "request" }` |
| `POST /api/auth/management/users/disable` | `{ "userId", "until"?, "reason"? }` | manage | 202 `{ "request" }` |
| `POST /api/auth/management/users/enable` | `{ "userId" }` | manage | 202 `{ "request" }` |
| `GET /api/auth/management/requests/<id>` | | manage | 200 `{ "request" }` |
| `GET /api/auth/management/requests` | `?status=`, `?userId=`, `?since=`, `?page=` | manage | 200 `{ "requests", page, pageCount, total }` |

- A request's `status` starts `pending`, then becomes `approved`, `denied` (with the admin's `note`), `expired` (nobody decided within 7 days) or `failed` (something had changed, named in `problem`). Asking again for the same change while one waits returns the same request.
- Admins are emailed when a request arrives, once per service in 5 minutes. Approving does what the Users screen does, and the person's history names the admin who approved.
- A service may only enable an account that a service's request disabled (409 `disabled_by_admin` otherwise). Admin accounts are refused (403 `admin_account`), and a service has at most 100 requests waiting (429 `too_many_pending`).
- Only a service's own token is accepted: no sign-in can ask for these scopes, so a person never holds one.

**Organizations** (`ORGANIZATION_API=true`, with `MANAGEMENT_API=true`): for a platform whose customers are companies. Add the platform as a service on **/admin/clients**, with the management API and the scopes `organizations:manage` and `organizations:accounts`, then choose it on **/admin/organizations**. That one client, the platform's, creates organizations under its own ids (`POST /api/auth/management/organizations`), sets the email domains each claims, checks their DNS records (`_next-identity.<domain>`), and acts on the accounts at those verified domains: look up, list, sign out, disable, enable, reset two-factor. It decides whether those accounts must sign in through the organization's single sign-on (`requireSso`), and whether they must set up two-factor unless they do (`requireTwoFactor`). For the company's own IT admin it asks for a **setup link** (single use, for a day): on `/setup` they prove their domains, add their identity provider over OpenID Connect or SAML, sign in through it once as a test, turn it on and require it, without an account on this server. These happen at once, without an admin's approval, but only for accounts the organization manages, never a guest's from another domain and never an admin's. Scopes `organizations:manage` and `organizations:accounts`; every change records the organization and the platform user named in `X-Acting-User`. A deployment admin sees organizations on **/admin/organizations** and can take a disputed domain claim away. Choosing another client there (new credentials) moves the platform's organizations to it. An app learns how someone signed in from their ID token: `auth_methods` lists how this sign-in was proven (`pwd`, `otp` and `mfa` after two-factor, `fed` through a company's or another identity provider, `email` for a link sent by email), and `sso_org` names the organization whose single sign-on it came through. To ask for more, such as two-factor before an organization's data, send the person to sign in again with `prompt=login`.

**Directory sync** (`SCIM=true` and `SCIM_TOKEN_SECRET`, with the organization API): an organization's Okta or Entra ID creates its people's accounts, changes them and turns them off over SCIM 2.0, at `/api/auth/scim/v2` with a token of the organization's own. One token per organization, valid for a year, stored only as a digest and shown once; a new one stops the last at once. It's made by the company's IT admin on the setup page (once a domain is proven, through a link the platform asked for with `organizations:directory`), by the platform through the organization API (`POST /api/auth/management/organizations/:id/scim/token`), or by a deployment admin on **/admin/organizations**. A directory reaches only accounts at its organization's verified domains, never an admin's: it links an existing confirmed account, replaces an unconfirmed one, and turning someone off disables the account, ends their sessions (apps get back-channel logout) and revokes their apps' tokens; turning them on again lifts only the directory's own disable. The groups it pushes are the platform's to read, with `organizations:accounts` (`GET /:id/groups`, a group's members, an account's groups), to map to its own roles.

</details>

<details>
<summary><strong id="token-exchange">Token exchange: an MCP server calling your APIs</strong></summary>

An MCP server mustn't pass the token it was sent on to another API. With token exchange (RFC 8693) it trades that token for one meant for the API it calls, acting for the same person. Its client, in the provisioning file, needs a policy:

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

```sh
curl -X POST https://auth.example.com/api/auth/oauth2/token \
  -u "$CLIENT_ID:$CLIENT_SECRET" \
  -d grant_type=urn:ietf:params:oauth:grant-type:token-exchange \
  -d subject_token="$TOKEN_IT_WAS_SENT" \
  -d subject_token_type=urn:ietf:params:oauth:token-type:access_token \
  -d resource=https://api.example.com
```

The new token is the person's, for that API only, with the scopes the policy allows, and its `act` claim names the MCP server. It has no refresh token and lasts the API's own lifetime (`access=` in `OAUTH_RESOURCES`), so give the APIs you exchange tokens for a short one. It ends with the person's session. `nextidp` does this with `exchangeToken()`, nextidp for Python with `exchange_token()` and nextidp for .NET with `ExchangeAsync()` and nextidp for Go with `ExchangeToken()`: each checks the MCP request's token locally against the kept keys, and keep each exchanged token until shortly before it expires, never past the token it came from, so a burst of tool calls costs one exchange; [apps/example-mcp](apps/example-mcp) is a working example.

</details>

## License

[MIT](LICENSE) · Made by **[@sajanv88](https://github.com/sajanv88)** · [sajankumarv.com](https://sajankumarv.com)
