// The example MCP server: one tool, list_orders, that calls a small orders API for the person
// who signed in, the way an MCP server should. It never passes the person's token on: it
// trades it for one meant for the orders API (token exchange, RFC 8693), with its own client.
// Both live in this one process, each checking its own tokens (nextidp/express):
//
//   <EXAMPLE_MCP_URL>/mcp     the MCP server (Streamable HTTP), tokens for it only
//   <EXAMPLE_MCP_URL>/orders  the API it calls, tokens for it only
//   <EXAMPLE_MCP_URL>/identity-events  webhooks from the auth server, for its client
//
// An MCP client finds the auth server from /.well-known/oauth-protected-resource/mcp, which
// every 401 names. Not shipped: it's for local development and the end-to-end suite.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import express from "express";
import { rateLimit } from "express-rate-limit";
import { idp } from "nextidp/express";
import { z } from "zod";

const env = process.env;
const origin = new URL(env.EXAMPLE_MCP_URL?.trim() || "http://mcp.localtest.me:3004").origin;
const issuer = env.EXAMPLE_AUTH_SERVER_URL?.trim() || "http://auth.localtest.me:3000";
const port = Number(new URL(origin).port || 3004);

/** The two APIs, exactly as OAUTH_RESOURCES lists them. */
const MCP = `${origin}/mcp`;
const ORDERS = `${origin}/orders`;
const SCOPE = "orders:read";

// The MCP server: tokens for /mcp, its metadata for MCP clients, and its own confidential
// client (from `pnpm db:seed`) to exchange tokens with.
const mcpAuth = idp({
  issuer,
  audience: MCP,
  clientId: env.EXAMPLE_MCP_CLIENT_ID,
  clientSecret: env.EXAMPLE_MCP_CLIENT_SECRET,
  resourceMetadata: { scopes: [SCOPE], name: "Example orders" },
  env: {},
});

// The orders API: it takes only tokens for itself, so the person's token for /mcp is refused
// here, and an exchanged one gets through.
const ordersAuth = idp({ issuer, audience: ORDERS, env: {} });

/** Made-up orders. Every person who signs in has the same three. */
const ORDER_LIST = [
  { id: "A-1001", item: "Desk lamp", status: "delivered" },
  { id: "A-1002", item: "Notebooks", status: "shipped" },
  { id: "A-1003", item: "Monitor arm", status: "processing" },
] as const;

const STATUSES = ["delivered", "shipped", "processing"] as const;

const app = express();
app.disable("x-powered-by");

// The routes that check tokens, by address: a check can ask the auth server (introspection,
// the JWKS) and the tool exchanges tokens, so nobody gets to make it do that without end.
const limited = rateLimit({
  windowMs: 60_000,
  limit: 120,
  standardHeaders: "draft-8",
  legacyHeaders: false,
});

app.get("/api/health", (_req, res) => {
  res.json({ status: "ok" });
});

// /.well-known/oauth-protected-resource/mcp
app.use(mcpAuth.resourceMetadata());

app.get("/orders", limited, ordersAuth.requireToken({ scopes: [SCOPE] }), (req, res) => {
  const token = ordersAuth.tokenOf(req);
  const status = typeof req.query.status === "string" ? req.query.status : undefined;
  res.json({
    // Whose orders: the person, as the auth server says.
    for: token?.subject,
    // Who asked: the MCP server's client, which exchanged the token (RFC 8693 `act`).
    actedBy: token?.claims.act ?? null,
    orders: ORDER_LIST.filter((order) => !status || order.status === status),
  });
});

/** An MCP server for one request, its tool calling the orders API with this person's token. */
function mcpServerFor(subjectToken: string): McpServer {
  const server = new McpServer({ name: "example-orders", version: "1.0.0" });
  server.registerTool(
    "list_orders",
    {
      title: "List my orders",
      description: "Lists the signed-in person's orders, optionally only those with a status.",
      inputSchema: { status: z.enum(STATUSES).optional() },
    },
    async ({ status }) => {
      const token = await mcpAuth.exchangeToken({
        subjectToken,
        resource: ORDERS,
        scopes: [SCOPE],
      });
      const url = new URL(ORDERS);
      if (status) url.searchParams.set("status", status);
      const response = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
      if (!response.ok) {
        return {
          isError: true,
          content: [{ type: "text", text: `The orders API answered ${response.status}.` }],
        };
      }
      return { content: [{ type: "text", text: JSON.stringify(await response.json()) }] };
    },
  );
  return server;
}

// Stateless Streamable HTTP: each POST is answered on its own, as JSON. A token without
// orders:read, or none, gets 401 or 403 naming the metadata.
app.post(
  "/mcp",
  limited,
  mcpAuth.requireToken({ scopes: [SCOPE] }),
  express.json(),
  async (req, res) => {
    const token = mcpAuth.tokenOf(req);
    if (!token) return;
    const server = mcpServerFor(token.raw);
    // No sessionIdGenerator: stateless, no session to keep between requests.
    const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      console.error("example-mcp: the request failed", error instanceof Error ? error.name : error);
      if (!res.headersSent) res.status(500).json({ error: "server_error" });
    }
  },
);

// Webhooks an admin added for this server's client on /admin/webhooks: nextidp checks each
// against the auth server's keys and answers 202, or RFC 8935's 400 when it doesn't check out.
app.post(
  "/identity-events",
  limited,
  mcpAuth.webhook((event) => {
    process.stdout.write(`example-mcp: webhook ${event.type}\n`);
  }),
);

// No streams and no sessions in a stateless server.
app.all("/mcp", (_req, res) => {
  res.status(405).set("allow", "POST").json({ error: "method_not_allowed" });
});

app.listen(port, () => {
  process.stdout.write(`example-mcp: ${MCP} (orders API ${ORDERS}), signing in at ${issuer}\n`);
});
