# example-mcp

An MCP server signed in to through Next-Identity Server, for local development and the
end-to-end suite. Not shipped. One tool, `list_orders`, calls a small orders API for the
person who signed in, the way an MCP server should: it trades their token for one meant for
the orders API (token exchange), instead of passing theirs on. Both run here, each taking
only tokens for itself (`nextidp/express`):

| Path | What |
|---|---|
| `/mcp` | The MCP server (Streamable HTTP, stateless). Needs `orders:read`. |
| `/.well-known/oauth-protected-resource/mcp` | Its protected resource metadata: where MCP clients sign in. |
| `/orders` | The orders API the tool calls. |
| `/identity-events` | Webhooks from the auth server for its client, checked by nextidp. Add one on `/admin/webhooks`. |
| `/api/health` | For the suite's start-up check. |

## Run it

1. In the repo root `.env`, give the auth server the two APIs and let MCP clients register:

   ```sh
   EXAMPLE_MCP_URL=http://mcp.localtest.me:3004
   OAUTH_RESOURCES=http://mcp.localtest.me:3004/mcp mcp, http://mcp.localtest.me:3004/orders
   OAUTH_API_SCOPES=orders:read
   CLIENT_REGISTRATION=open
   ```

2. `pnpm db:seed`: it creates the MCP server's own client, with a token exchange policy from
   `/mcp` to `/orders`, and prints `EXAMPLE_MCP_CLIENT_ID` and `EXAMPLE_MCP_CLIENT_SECRET`
   once. Put both in `.env`.
3. `pnpm --filter example-mcp dev`, beside the auth server's `pnpm dev`.

Point an MCP client at `http://mcp.localtest.me:3004/mcp`. Cursor registers itself and signs
you in; Claude needs a metadata document on a public host, which a local server can't be. The
end-to-end suite plays the client itself (`apps/tests/features/08-mcp.feature`).
