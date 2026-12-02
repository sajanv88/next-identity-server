# nextidp for Python

OpenID Connect sign-in for Flask and FastAPI apps, and OAuth token checks for APIs and MCP servers, against [next-identity-server](https://github.com/sajanv88/next-identity-server) or any OpenID provider.

**Not usable yet.** This release holds the name on PyPI and has no API. The first usable release, 0.1.0, covers APIs and MCP servers: access token checks, protected resource metadata (RFC 9728) and token exchange (RFC 8693). Sign-in follows in 0.2.0.

For JavaScript, [`nextidp` on npm](https://www.npmjs.com/package/nextidp) does all of this today.

## Development

```sh
uv sync
uv run ruff check
uv run ruff format --check
uv run mypy
uv run pytest
```

## License

MIT
