# example-py

A FastAPI app that signs people in through [nextidp for Python](../../packages/nextidp-py), on `http://py.localtest.me:3005`, with its sessions in a `MemoryStore`. The E2E suite plays it in `features/09-python.feature`.

## Running it

1. `pnpm db:seed` registers its client and prints `EXAMPLE_PY_CLIENT_ID` and `EXAMPLE_PY_CLIENT_SECRET`. Put them in the repo root `.env`, beside `EXAMPLE_SESSION_SECRET`.
2. Start the auth server (`pnpm dev`), then this app from the repo root, with those settings in the environment:

```sh
uv run --project apps/example-py uvicorn app:app --app-dir apps/example-py --host 127.0.0.1 --port 3005
```

3. Open `http://py.localtest.me:3005` and sign in. "Sign out of the auth server too" ends the session there as well (RP-initiated logout) and comes back here.

Back-channel logout isn't set up: the auth server sends logout tokens only to an https address that isn't private, which a local run doesn't have. The package's own tests cover it against a fake auth server.
