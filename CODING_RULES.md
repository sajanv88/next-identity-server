# Coding rules

These are the rules the code in this repository follows. [CONTRIBUTING.md](CONTRIBUTING.md) covers how to set up, test and open a pull request. This page covers how to write the code itself. Where a tool enforces a rule (Biome, stylelint, the compilers, ruff, mypy, staticcheck), the tool is the authority, and the rule here says why it exists.

Next-Identity Server signs people in to other people's apps, so most of these rules are about not leaking something or not trusting something. When a rule and convenience disagree, the rule wins.

## Rules for every language

**Trust nothing that arrives from outside.**
- Validate every input where it enters: a form, a query string, a header, a request body, a webhook, a document fetched from another server. In TypeScript that's a valibot schema, in Python and .NET the typed parsing the package already has, in Go an explicit check.
- Authorise against the resource itself, not the page that led to it. A server action or endpoint finds the record again and checks that this person or client may touch it, even when the page already checked.
- A destination someone posted (`returnTo`, `next`, a callback URL) goes through `safeReturnPath` or `redirectToSafePath`. A redirect to another site after a form post is rendered by `LeavingFor`, never a server redirect.
- A request to an address someone else chose (an identity provider's issuer, SAML metadata, a client metadata document, a webhook URL) goes through the existing transports: `idpFetch`, the client metadata transport, `webhookTransport`. They resolve the address once, refuse private addresses, follow no redirects, and cap time and size. Never call `fetch` on such a URL directly.

**Fail closed.** A token, signature or session that can't be checked is refused (a 401, a 503), never let through. A cache that can't be refreshed keeps its last good value or refuses; it never treats "unknown" as "allowed".

**Never leak what you hold.**
- Never log, trace, store in the activity log, or put in a webhook payload: a password, a token, a secret, a one-time code, or an error message from another service. Span attributes are fixed words and ids only.
- Log errors by their code, not their message or the error object. An HTTP client's error can carry the request, Authorization header included.
- Store tokens you hand out as hashes (SHA-256, or an HMAC for directory tokens), and show the token once.
- Show people fixed messages, picked by error code (`authErrorKey`, `authErrorMessage`). Never show the server's text.
- Give the same answer, in the same time, whether or not an email address has an account. Emails are rendered and sent after the response (`sendEmailInBackground`) so timing reveals nothing.

**Keep the SDKs in step.** The npm, Python, .NET and Go packages behave the same way: the same routes, cookie names, rules for `prompt`, `login_hint`, `ui_locales` and `organization`, and the same refusals. A behaviour change in one is a change in all four, or an issue that says which are left. Shared test vectors (`webhook-vectors.json`, `sealed_vectors.json`, `jose_vectors.json`) are copied byte for byte, and CI compares the copies.

**Add dependencies rarely.** Each one is code that runs inside an identity server. In the pnpm workspace it goes in the `catalog:` of `pnpm-workspace.yaml` and is referenced as `"catalog:"`; nextidp's own dependencies go in the `catalog:nextidp` named catalog as ranges. Python dependencies through `uv add`, .NET versions in `Directory.Packages.props`, Go through `go get` and `go mod tidy`.

## TypeScript

The shared `packages/tsconfig/base.json` turns on `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`, `noImplicitReturns` and `verbatimModuleSyntax`. Write code that passes them without casts.

- No `any`. Take `unknown` and narrow it, usually with a valibot schema.
- `import type` for anything used only as a type (`verbatimModuleSyntax` requires it).
- No `enum`. Use a union of string literals, or an `as const` object when you need the values at run time.
- An indexed read (`list[0]`, `record[key]`) may be `undefined`. Handle it; don't silence it with `!`.
- An optional property is left out, never set to `undefined` (`exactOptionalPropertyTypes`). Build objects with a conditional spread: `...(until ? { until } : {})`.
- Model outcomes as discriminated unions (`{ kind: "ok" } | { kind: "not-found" } | …`) and return them for expected failures. Throw only for bugs and for things the caller can't handle.
- No `console.log`. `console.error` and `console.warn` are allowed for real problems, and they log codes (see above).
- Biome formats: two spaces, double quotes, semicolons, trailing commas, lines up to 100. Let `pnpm lint:fix` do it.

## The auth server (`apps/auth-server`)

### Where code goes

- `src/app/` is routing only: thin `page.tsx`, `layout.tsx` and `route.ts` files that call into features and shared code.
- A feature lives in `src/features/<feature>/`: `components/`, `actions/` (server actions), `schemas/` (valibot), `server/` (server-only logic), `types.ts`, and `index.ts`, its public API.
- Code outside a feature imports it only as `@/features/<name>`. Inside a feature, imports are relative and never leave the feature's folder. `src/shared/` never imports from `src/features/`. Biome enforces all three.
- A module that reads secrets, the database or `env()` starts with `import "server-only"`.

### Server and client components

- Server Components by default. `"use client"` goes on the smallest component that needs state, effects, browser APIs or event handlers, never on a page because one button needs a handler.
- Props that cross into a client component are serialisable. A page passes its own strings to its client form as a `t` prop, never a whole dictionary.

### Server actions and route handlers

Every server action follows the same order:

1. Check the session with its own page as the way back: `requireSession(path)` or `requireAdmin(path)`. Layouts don't re-run on every navigation, so a page's layout checking is not enough.
2. Parse the form with its valibot schema (`parseForm`). Never pass `FormData` or a raw object on to a query.
3. Check Turnstile when the form posts typed input: `withCaptcha(callAuth, captchaToken(form))` for Better Auth endpoints, `formPassesTurnstile` for the admin's own endpoints.
4. Call one function in the feature's `server/` folder, inside `traceFlow("<flow>", …)`. That function takes its dependencies (an `AuthCaller`, the database, the actor, `sendEmail`, `env`) as arguments, so tests can call it directly.
5. Return a state for the form, with error keys turned into words (`localizeErrors`, `errorText`).

Other rules for actions and route handlers:
- Browser sign-in flows call Better Auth through `callAuth`, never `auth.api.*`: the server API skips the rate limiter and the hooks that read the app's signed query.
- Auth forms work with JavaScript off (the page re-renders with the action's state), except where Turnstile is on.
- A route handler that uses Better Auth starts with `await connection()` so it's never prerendered. Better Auth itself is built on first use (`getAuth()`), never at import, so `next build` needs no secrets.
- A new action that signs someone in, changes credentials or changes a client gets its own flow name in the `AuthFlow` union.

### Settings

- A setting that differs between environments is read on the server through `env()` (`src/shared/config/env.ts`), with its schema in `env-schema.ts`. `env()` refuses bad or half-set values at startup; give a new setting the same treatment.
- `NEXT_PUBLIC_*` is baked in at build and the same everywhere. Never put a per-environment value there, and never use `next.config.ts`'s `env` key.
- A value several bundles share (a cache of the trusted origins, the webhook sender) lives on `globalThis` through the existing helpers (`createCachedRead`). Next bundles the API routes apart from the server actions, so a module-level variable would be one copy per bundle.

### Better Auth and the database inside a request

- Inside a Better Auth database hook or endpoint that runs in a transaction, read and write through that transaction's adapter (`getCurrentAdapter`, `internalAdapter`). A separate query through `@repo/db` there waits on the transaction's lock and deadlocks.
- End sessions through Better Auth (`internalAdapter.deleteSession`, the admin endpoints), never a plain SQL delete. The session-delete hook is what sends back-channel logout to apps.
- Changing the Better Auth configuration means changing or extending `src/shared/auth/auth-config.test.ts`.

### Text people read

- Words on the sign-in pages, consent, My profile, the top bar, error pages and in emails go in all three dictionaries in `src/shared/i18n/dictionaries/` (`en.json`, `nl.json`, `ta.json`). `tsc` fails on a missing key, and a test fails on an extra one or a changed placeholder. The admin screens stay in English.
- Server code decides in keys (`message("emailRequired")`, `authErrorKey`), and the action turns them into words for the page's language.
- Dates and numbers are formatted with `Intl` in the page's language.
- Emails are React Email components built from `EmailLayout` and its parts, with inline styles in hex. Mail apps ignore stylesheets and CSS variables.

### UI and styles

- The UI is [nuvui](https://nuvui.nuvraxis.com). Read a component's page before using it; the version is the `@nuvui/react` in `apps/auth-server/package.json`. Change how something looks through its props first, then its `--nuv-*` variables, then tokens.
- Styles are SCSS, one BEM block per file beside its component, imported by the component (global, not `.module.scss`). stylelint checks:
  - class names are kebab-case BEM: `block`, `block__element`, `block--modifier`;
  - nesting is `&__element` and `&--modifier`, one level deep;
  - every color is a token, never a hex value or a color name;
  - no `!important`, no ids, no `div.class` selectors;
  - `@use`, never `@import`;
  - never a `.nuv-` class: set the component's variable instead.
- Accessibility rules are errors in Biome. Every input has a label, every icon button a name, and anything that moves on its own can be paused.

### Telemetry

- Each server action wraps its feature call in `traceFlow`. Code that `createAuth` runs itself uses `traceStep` from `trace-step.ts`, which imports nothing from Next: the seed and provisioning scripts run `createAuth` in plain Node, and CI fails if their bundles import a `next/…` path.
- Span attributes and metric labels are fixed words and ids, never an email, name, code, token or error message.

## The database (`packages/db`)

- It's the only package that imports `drizzle-orm` or `pg`. Apps import `db`, types and query functions from `@repo/db`.
- Query functions live in `src/queries/`, take the executor (the database or a transaction) as their first argument, and hold no business rules.
- Ids are UUIDs and times are `timestamptz`. Better Auth runs with `generateId: "uuid"`; the adapter refuses to start otherwise.
- To change the schema: edit `src/schema/`, run `pnpm db:generate`, read the SQL, and commit it with the change. Never edit a migration that's already committed; add a new one. Never `drizzle-kit push` outside a throwaway local database.
- A table of ours that a Better Auth hook must touch inside its transaction is declared as a model to Better Auth and mapped in `createAuthAdapter`, so the hook can reach it through the transaction's adapter.
- Adding or upgrading a Better Auth plugin is a schema change, a migration, and an update to `src/auth-adapter.test.ts`.

## nextidp for Node.js (`packages/nextidp`)

- One source, built twice by esbuild into ES modules and CommonJS. Relative imports end in `.js`; Biome enforces it.
- The core speaks Web `Request` and `Response` only, so it runs on edge runtimes. Node-only code stays in `node-http.ts`, `node-adapter.ts`, `node.ts`, `express.ts`, `fastify.ts` and `nestjs.ts`; the edge test fails the build if a Node built-in reaches the core.
- Caches belong to an instance (`createIdp`), never to module scope, so two configurations in one process never share state.
- A failed request is rethrown as a bare `Error` with a message, never the HTTP client's error, which can hold the request and its credentials.
- Settings are checked on first use, and one `misconfigured` error names every problem at once.
- A change goes under `## Unreleased` in its `CHANGELOG.md`.

## nextidp for Python (`packages/nextidp-py`)

- Python 3.11 and up, managed with uv. ruff (with the rule set in `pyproject.toml`, security rules included) and mypy in strict mode must pass.
- The async code in `src/nextidp/_async/` is the source. `src/nextidp/_sync/` is generated from it by `scripts/generate_sync.py`; never edit it by hand, and a test fails when it's stale.
- Keep `await` out of f-strings: the generator misses it before Python 3.12.
- Raise `RequestFailedError` outside the `except` block, so no httpx error (which holds the request's headers) is chained to it.
- Cookies and stored sessions use the npm package's JSON shape, camelCase keys included, so the two packages read each other's data.

## nextidp for .NET (`packages/nextidp-dotnet`)

- The SDK is pinned by `global.json`; every package version is in `Directory.Packages.props`. Builds treat warnings as errors, with nullable reference types and the recommended analyzers on.
- Microsoft.Extensions packages stay on 10.x, so apps on .NET 10 aren't forced to upgrade.
- The `NextIdp` package is Native AOT compatible: no reflection-based binding or serialization. Use the configuration binding generator, read JSON from `JsonElement` by hand, and map endpoints with `RequestDelegate`s.
- Read optional claims with `TryGetClaim`, not `TryGetPayloadValue<JsonElement>`, which misses strings and numbers.
- `dotnet format --verify-no-changes` must pass.

## nextidp for Go (`packages/nextidp-go`)

- Go 1.26 and up. `gofmt`, `go vet`, staticcheck, govulncheck and `go mod tidy -diff` must all be clean.
- Errors are `*nextidp.Error` with a `Code`. Never keep or wrap the `net/http` client's error.
- `New` checks every setting and makes no request.
- In the Fiber adapter, copy any value you keep past the handler: fasthttp reuses its buffers.
- A type that holds a secret (`DirectoryToken`) leaves it out of `String`, `GoString` and `LogValue`.

## Tests

- Every change comes with tests, and a bug fix with a test that fails without it.
- Test through the real thing. The auth server's tests run the real Better Auth configuration over HTTP against PGlite (`@repo/db/testing`) through the test harness, and call the features' server functions with the harness's browser. Don't mock our own code to make a test pass.
- The SDKs test against their fake identity provider (`test/fake-issuer.ts` and its ports), and against real framework servers (Express, Fastify, Nest, FastAPI, Flask, ASP.NET Core, chi, Fiber).
- Outside parties are played from their specs: TOTP codes by an independent RFC 6238 implementation, passkeys by the software authenticator, SAML and OpenID Connect providers by test IdPs. Keys and certificates are made when the test runs; never commit a private key.
- A flow people click through gets a Playwright scenario in `apps/tests/features`. The example apps don't get E2E tests of their own.

## Comments and names

- Comment only where the code can't explain itself: why something is done, or a trap the next person would walk into. Never a comment per line, and never one that repeats the code.
- No commented-out code. Git keeps the history.
- Name things by what they mean to the person or app using them: `removeGrant`, `signedOidcQuery`, `freshSignInAsked`. Avoid `data`, `info`, `handle`, `manager` and `helper`.
- Error codes, flow names and activity types are stable, lower-case identifiers (`sso_email_outside_domain`, `admin.webhook.create`). Apps and dashboards depend on them, so don't rename one without a reason and a changelog entry.
