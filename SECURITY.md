# Security policy

Next-Identity Server signs people in to other apps, so a hole in it can be a hole in all of them. If you've found one, thank you: please tell us privately first.

## Reporting a vulnerability

Report it through GitHub's private vulnerability reporting: **[open a draft advisory](https://github.com/sajanv88/next-identity-server/security/advisories/new)**. Only you and the maintainers can see it.

Please don't open a public issue, pull request or discussion for it, and don't post it elsewhere until a fix is released.

A useful report has:

- what's affected: the auth server (and its version or image tag), the Helm chart, or nextidp for Node.js, Python, .NET or Go (and its version);
- the steps to reproduce it, or a proof of concept;
- what an attacker gains, and what they need first (an account, an admin role, a registered client, a position on the network);
- any settings it depends on, such as `CLIENT_REGISTRATION`, `MCP_CLIENT_HOSTS` or `COOKIE_DOMAIN`.

The conversation happens in the advisory. Once a fix is ready it's released as a patch, and the advisory is published with a CVE when one applies. You're credited unless you'd rather not be.

## Supported versions

Fixes go into the latest release of each part, so upgrade to get them.

| Part | Supported |
| --- | --- |
| Auth server: image `ghcr.io/sajanv88/auth-server` and the Helm chart | The latest `vX.Y.Z` release |
| `nextidp` on npm | The latest release |
| `nextidp` on PyPI | The latest release |
| `NextIdp`, `NextIdp.AspNetCore` and `NextIdp.Grpc` on NuGet | The latest release |
| The Go module `github.com/sajanv88/next-identity-server/packages/nextidp-go` | The latest release |

## In scope

- The auth server in `apps/auth-server`: sign-in, two-factor, the OAuth and OpenID Connect endpoints, consent, the admin screens, the shared session cookie, and its database code in `packages/db`.
- The container image and the Helm chart, as shipped.
- nextidp for Node.js (`packages/nextidp`), Python (`packages/nextidp-py`), .NET (`packages/nextidp-dotnet`) and Go (`packages/nextidp-go`).

## Out of scope

- The example apps (`apps/example-client`, `apps/example-mcp`, `apps/example-py`, `apps/example-dotnet`, `apps/example-go`), the landing page, the end-to-end tests and `tools/`: they aren't shipped. Report a problem in them only if it's in code people would copy, such as how an example uses `nextidp`.
- A vulnerability in a dependency, such as Better Auth, Next.js or OpenSSL: report it to its project. Tell us too if this project is affected in a way the upstream fix doesn't cover.
- Problems that need settings the documentation warns against, such as a `COOKIE_DOMAIN` shared with apps you don't trust, or `CLIENT_REGISTRATION=open` without wanting anyone to register a client.
- Rate limits being reachable, or a missing header, without a way to exploit it.
- Denial of service through sheer volume of traffic.

## Testing

Test against your own deployment, never someone else's. `docker compose up` and the [guide](https://nextidp.dev/docs/) give you one in minutes.
