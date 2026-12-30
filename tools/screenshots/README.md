# Screenshots for the guide

Takes every screenshot in the guide (`apps/landing/src/content/docs`) from the auth server's production image, the way it runs in a deployment: behind TLS, sending email over SMTP with TLS, on a database of its own. One command, and the same pictures every time. This is tooling only: nothing here is shipped.

```sh
cd tools/screenshots
pnpm install
pnpm exec playwright install chromium   # once
pnpm shots
```

It needs Docker, Node 26, pnpm and `openssl` (on Windows, the one Git for Windows brings is found by itself; `OPENSSL` names another). Ports 8443 and 15433 on 127.0.0.1 must be free. Your `.env` and your database aren't touched: everything it starts is removed at the end.

| Option | What it does |
|---|---|
| `--image <tag>` | The image to run, `auth-server:shots` by default. Built from `apps/auth-server/Dockerfile` when it doesn't exist. |
| `--build` | Build the image again first, after a change to the app. |
| `--only <names>` | Only these shots, by name, comma-separated: `--only mcp-consent,mcp-clients`. |
| `--keep` | Leave the server running at `https://auth.localtest.me:8443` afterwards, `admin@localtest.me` with the password in `.work/admin-password.txt`. |

## What it does

1. **A CA of its own** (`openssl`), and one certificate from it for `auth.localtest.me` and the SMTP sink. The browser is told to accept it; the auth server trusts it through `NODE_EXTRA_CA_CERTS`, and checks it as it would any SMTP server's.
2. **A private Docker network** with Postgres (compose.yaml's image, by digest), an SMTP sink (`server/smtp-sink.mjs`: TLS on 465, keeps each email in `.work/mail`) and a TLS proxy (`server/https-proxy.mjs`: `https://auth.localtest.me:8443` to the server, with `X-Forwarded-For`), both on the image's own Node.
3. **The data**, through the repo's own scripts against that database: `pnpm db:migrate`, `pnpm db:seed` (the admin and the example app), `pnpm clients:provision data/clients.json`, and `data/people.sql` for the admin's user page (Ada Lovelace, her two devices, and Grace Hopper's changes in her history), and `data/activity.sql` for who has access to the CRM and what happened (Ada and Margaret Hamilton allowed it, the nightly jobs were refused an API; times relative to now). The scripts read the repo's `.env` for anything the run doesn't set, so the run sets what would clash with it (`ORGANIZATION_API`). The secret and the admin's password are made for the run and never shown.
4. **The server, eight times**, each with the settings its shots need, and Chromium driving it (`capture.ts`): a 1280×800 window at 1.5× (1920×1200 pixels), light, UTC, reduced motion, from the documentation address `203.0.113.50`.
5. **Into the guide's folder**: WebP for the sign-in and consent pages, PNG for the rest.

| Server | Shots |
|---|---|
| `APP_NAME=Sajan's Org`, one API (`https://crm.localtest.me`, scope `crm`) | `sign-in`, `admin-clients`, `new-client` (a confidential app given the CRM API), `client-secret`, `new-service` (a service, not created), `sessions`, `admin-user`, `admin-activity` (the activity screen), `client-page` (the CRM's page: people with access, recent activity), `consent`, `email` |
| The same, with Google, Microsoft and GitHub (placeholder keys: the buttons are only shown) | `social-sign-in` |
| An MCP server (`https://mcp.localtest.me/mcp mcp`), `CLIENT_REGISTRATION=token`, and the MCP server's client from `data/mcp-clients.json` with a token exchange policy to the API | `registration-token` (an admin makes one), `mcp-consent` (a desktop agent registers itself with it, with a loopback redirect, and asks the admin), `mcp-clients` (the clients page after) |
| `MANAGEMENT_API=true`, the billing console's client from `data/management-clients.json`, and its requests from `data/management-requests.sql` (Alan Turing and Katherine Johnson join Ada; the times are relative to now, so they're still waiting) | `admin-requests` (the requests screen), `admin-request-approve` (approving Alan's disable, with a note), `admin-request-deny` (denying Ada's sign-out, with a note), `admin-requests-decided` (the decided view after them) |
| The plain settings, with Acme's OpenID Connect provider from `data/sso-providers.sql` (verified, required, three people), and Globex's SAML metadata made for the run (a certificate from `openssl`; it asks for signed requests) | `new-sso-provider` (an admin adds Globex from its metadata), `sso-provider` (its page: the DNS records to create), `sso-provider-saml` (what Globex's IdP needs, our signing certificate among them), `admin-sso` (the providers), `sso-sign-in` (signing in with a work email) |
| With the management API's and single sign-on's data too (loaded once, so `--only` gets them): `MANAGEMENT_API=true`, `TRUSTED_ORIGINS` with two origins (`https://app.localtest.me`, `https://crm.localtest.me`) and `LOCALES=en,nl,ta` | `add-origin` (an admin adds the billing console's origin), `admin-origins` (the trusted origins screen: the deployment's two locked, the added one), `admin-overview` (the admin area's cards), `admin-languages` (the Languages screen, all three on) |
| `MANAGEMENT_API=true`, `ORGANIZATION_API=true`, `SCIM=true` (a token secret made for the run), and two organizations from `data/directory.sql` (Initech with `initech.com` proven, Hooli waiting on its record) | `directory-token` (an admin makes Initech's directory token: the SCIM base URL and the token, shown once), `admin-organizations` (the organizations screen after Initech's identity provider used the token: two people and a group pushed over SCIM) |
| Last, `MANAGEMENT_API=true`, with webhooks on and one for the billing console from `data/webhooks.sql` (its deliveries over the last day; none waits to be sent, since the production image sends only to a public https address) | `admin-webhooks` (the webhooks screen), `add-webhook` (Add webhook filled in for the nightly jobs, the payload of `user.deleted` open, not sent), `webhook-page` (the billing console's webhook and its deliveries) |

`two-factor.png` isn't taken here: its QR code and setup key change with every run, and it has no name in it.

## When a shot fails

The steps find things by their role and name, as the end-to-end suite does (`apps/tests`), so a changed label breaks the step that looks for it. `--keep` leaves the server up to look; `docker logs screenshots-auth` has the server's log.
