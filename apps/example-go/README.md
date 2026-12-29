# example-go

Two Go apps that sign people in through [nextidp for Go](../../packages/nextidp-go), over the same pages, with their sessions in a `MemoryStore`:

- `cmd/chi`: chi on `net/http`, on `http://go.localtest.me:3006`.
- `cmd/fiber`: Fiber v3 through `fiberidp`, on `http://fiber.localtest.me:3007`.

It uses the package in this repository (a `replace` in `go.mod`), on Go 1.27.5.

## Running it

1. `pnpm db:seed` registers a client for each and prints `EXAMPLE_GO_CLIENT_ID`/`EXAMPLE_GO_CLIENT_SECRET` and `EXAMPLE_FIBER_CLIENT_ID`/`EXAMPLE_FIBER_CLIENT_SECRET`. Put them in the repo root `.env`, beside `EXAMPLE_SESSION_SECRET`.
2. Start the auth server (`pnpm dev`), then either app from the repo root, with those settings in the environment:

```sh
go -C apps/example-go run ./cmd/chi
go -C apps/example-go run ./cmd/fiber
```

3. Open `http://go.localtest.me:3006` or `http://fiber.localtest.me:3007` and sign in. "Sign out of the auth server too" ends the session there as well (RP-initiated logout) and comes back here.

`EXAMPLE_GO_URL` and `EXAMPLE_FIBER_URL` move them; each listens on 127.0.0.1 at its URL's port. Back-channel logout isn't set up: the auth server sends logout tokens only to an https address that isn't private, which a local run doesn't have. The package's own tests cover it against a fake auth server.
