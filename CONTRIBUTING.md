# Contributing to Next-Identity Server

Thanks for helping. This page covers setting up the repo, the rules the code follows, and what a pull request needs before it's merged.

Found a security problem? Don't open an issue or a pull request for it. Follow [SECURITY.md](SECURITY.md) and report it privately.

## Before you start

- **A bug:** open an issue with the version or image tag, the settings involved, the steps to reproduce it, and what you expected instead.
- **A small fix** (a typo, a wrong message, a failing edge case): open a pull request straight away.
- **A feature or a larger change:** open an issue first and describe what you want to do. An identity server has a lot of moving parts, and agreeing on the approach first saves you rewriting it.

## Set up the repo

You need Docker, Node.js 26 (the exact version is in `.node-version`) and pnpm 12. Fork the repository on GitHub, then follow the [Quick start](README.md#quick-start) in the README with your fork's address in place of this one: clone, `pnpm install`, copy `.env.example` to `.env`, `docker compose up -d`, `pnpm db:migrate`, `pnpm db:seed`, `pnpm dev`.

To work on an SDK outside Node.js you also need its own toolchain:

| SDK | Folder | Toolchain |
| --- | --- | --- |
| Python | `packages/nextidp-py` | [uv](https://docs.astral.sh/uv/) |
| .NET | `packages/nextidp-dotnet` | the .NET SDK pinned in its `global.json` |
| Go | `packages/nextidp-go` | Go 1.26 or newer |

The [Development](README.md#development) section of the README lists what lives where.

## Rules the code follows

The short version is below. [CODING_RULES.md](CODING_RULES.md) has every rule, for each language, with the reasons behind them.

**Tooling**
- pnpm only. Don't use `npm`, `npx` or `yarn` in scripts, docs or commands; use `pnpm`, `pnpm dlx` and `pnpm exec`.
- New dependencies go in the `catalog:` of `pnpm-workspace.yaml`, and packages refer to them as `"catalog:"`.
- Python is a uv project (`uv add`, `uv sync`, `uv run`), never `pip install`.
- Biome formats and lints everything except SCSS, and stylelint checks the SCSS. Don't add ESLint or Prettier. `pnpm lint:fix` fixes most of what they report.

**The auth server (`apps/auth-server`)**
- `src/app` is routing only. Logic lives in `src/features/<feature>/` (components, actions, schemas, server code) and `src/shared/`. Other code imports a feature only through `@/features/<name>`, and `shared/` never imports from `features/`. Biome enforces these boundaries.
- Server Components by default. Put `"use client"` only on the smallest component that needs state, effects or event handlers.
- Every server action and route handler checks the session, validates its input with valibot, and checks that the person may touch that resource. Do this even when the page already checked.
- The UI is built with [nuvui](https://nuvui.nuvraxis.com). Read a component's documentation before using it, and change its look through props, then `--nuv-*` variables, then tokens.
- Styles are SCSS with BEM class names, one block per file beside its component. Every color is a token, and there's no `!important`.
- Any new text people see on the sign-in pages, consent, My profile or in emails goes into all three dictionaries in `src/shared/i18n/dictionaries/` (English, Dutch and Tamil). The admin screens stay in English.
- Settings that differ between environments are read on the server through `env()` in `src/shared/config/env.ts`, with their schema in `env-schema.ts`.

**The database (`packages/db`)**
- This is the only package that imports `drizzle-orm` or `pg`. Apps use the query functions it exports.
- To change the schema, edit `packages/db/src/schema/`, run `pnpm db:generate`, read the SQL it wrote and commit it. Never edit a migration that's already committed; add a new one.

**Writing code**
- Add a comment only where the code can't explain itself: why something is done, not what the next line does.
- Never log or store a password, token, email address or error message in traces, the activity log or webhook payloads.

## Tests

Every change comes with tests.

- **Auth server and database:** `pnpm test` runs Vitest. The tests run the real auth configuration over HTTP against an in-memory Postgres (PGlite), so write them the same way: drive the endpoint or server action, then check what the person or app would see. If you change the auth configuration, change or extend `apps/auth-server/src/shared/auth/auth-config.test.ts`.
- **nextidp for Node.js:** `pnpm --filter nextidp test`, against the fake identity provider in `packages/nextidp/test`.
- **Python:** from `packages/nextidp-py`, run `uv run ruff check`, `uv run ruff format --check`, `uv run mypy` and `uv run pytest`. The sync client is generated from the async one, so edit `src/nextidp/_async/`, never `_sync/`, and regenerate with `uv run python scripts/generate_sync.py`.
- **.NET:** from `packages/nextidp-dotnet`, run `dotnet format --verify-no-changes`, `dotnet build` and `dotnet test`.
- **Go:** from `packages/nextidp-go`, run `gofmt -l .` (it should print nothing), `go vet ./...` and `go test -race ./...`.
- **End to end:** the Playwright scenarios in `apps/tests` need every app running and some extra settings. Maintainers run them in CI, so you don't have to run them locally, but add or change a scenario in `apps/tests/features` when you change a flow a person clicks through.

Before you open the pull request, run:

```sh
pnpm typecheck && pnpm lint && pnpm test && pnpm build
```

## Pull requests

- Fork the repository, make a branch in your fork from `main`, push it there, and open the pull request from your fork against `main` here.
- Keep one change per pull request. A fix and an unrelated refactor are two pull requests.
- Commit messages and the pull request title use the form `type(scope): what changed`, in the present tense and lower case, for example `fix(two-factor): center the code boxes` or `feat(nextidp-py): verify webhooks`. Types used here: `feat`, `fix`, `docs`, `test`, `ci`, `refactor`, `chore`.
- In the description, say what changed and why, and how you tested it. For a visible change, add a screenshot.
- If you used an AI tool to write any of the code, tests or text, say so in the description. By doing so you confirm that you have read and verified every line yourself, and tested the change by hand, not only through the automated tests. You're responsible for the change either way.
- A change to an SDK goes under the `## Unreleased` heading of that SDK's `CHANGELOG.md`.
- If you change a setting, an endpoint or a flow, update the README, the guide in `apps/landing` and `CLAUDE.md` where they describe it.

Checks run on every pull request (lint, type checks, tests, builds, the Docker image and the Helm chart), each only for the parts your change touches. All of them must pass, and a maintainer reviews the change before it's merged. Releases are made by the maintainers.

## License

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE), like the rest of the project.
