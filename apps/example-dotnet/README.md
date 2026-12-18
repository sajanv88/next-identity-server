# example-dotnet

An ASP.NET Core app (Razor Pages) that signs people in through [nextidp for .NET](../../packages/nextidp-dotnet), on `http://dotnet.localtest.me:3008`, with its sessions in a store (`AddDistributedMemoryCache()`). It references the packages by project, so it runs this checkout's code. The E2E suite plays it in `features/15-dotnet.feature`.

## Running it

1. `pnpm db:seed` registers its client and prints `EXAMPLE_DOTNET_CLIENT_ID` and `EXAMPLE_DOTNET_CLIENT_SECRET`. Put them in the environment, or in the repo root `.env` for the E2E suite.
2. Start the auth server (`pnpm dev`), then this app from the repo root (the .NET SDK that `packages/nextidp-dotnet/global.json` names):

```sh
dotnet run --project apps/example-dotnet
```

3. Open `http://dotnet.localtest.me:3008` and sign in. "Sign out of the auth server too" ends the session there as well (RP-initiated logout) and comes back here.

Back-channel logout isn't set up: the auth server sends logout tokens only to an https address that isn't private, which a local run doesn't have. The package's own tests cover it against a fake auth server.
