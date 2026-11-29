import { createHash, randomBytes } from "node:crypto";
import { type APIRequestContext, expect, request } from "@playwright/test";
import { AUTH_URL, MCP_URL } from "../support/env";
import { randomIp } from "../support/people";
import { submitSignIn } from "../support/ui";
import { Given, me, Then, When, type World } from "./fixtures";

// An MCP client's part, as Cursor plays it: everything it learns, it learns from the MCP
// server's 401 and the documents that leads to (RFC 9728, then RFC 8414); it registers itself
// (RFC 7591) with a loopback redirect, and signs the person in with PKCE in the browser.

const MCP = `${MCP_URL}/mcp`;
const ORDERS = `${MCP_URL}/orders`;
/** Where the client says it listens: the browser never reaches it, the step reads the URL. */
const CALLBACK = "http://127.0.0.1:47231/callback";

type Mcp = NonNullable<World["mcp"]>;

function mcpOf(world: World): Mcp {
  if (!world.mcp) throw new Error("No MCP client yet.");
  return world.mcp;
}

async function client(): Promise<APIRequestContext> {
  return request.newContext({ extraHTTPHeaders: { "x-forwarded-for": randomIp() } });
}

/** A JSON-RPC call to the MCP server, as Streamable HTTP sends it. */
async function callMcp(token: string | undefined, method: string, params: unknown) {
  const api = await client();
  try {
    const response = await api.post(MCP, {
      headers: {
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      data: { jsonrpc: "2.0", id: 1, method, params },
    });
    return {
      status: response.status(),
      challenge: response.headers()["www-authenticate"] ?? "",
      body: response.status() === 200 ? await response.json() : undefined,
    };
  } finally {
    await api.dispose();
  }
}

function claimsOf(token: string): Record<string, unknown> {
  const [, payload = ""] = token.split(".");
  return JSON.parse(Buffer.from(payload, "base64url").toString()) as Record<string, unknown>;
}

Given("the example MCP server is set up", async ({ $test }) => {
  // It needs its own client, which `pnpm db:seed` makes when OAUTH_RESOURCES has its APIs.
  $test.skip(
    !process.env.EXAMPLE_MCP_CLIENT_ID || !process.env.EXAMPLE_MCP_CLIENT_SECRET,
    "Set up apps/example-mcp first: see its README (OAUTH_RESOURCES, then pnpm db:seed).",
  );
});

When("an MCP client calls the MCP server without a token", async ({ world }) => {
  const answer = await callMcp(undefined, "tools/list", {});
  world.mcp = { challenge: answer.challenge, status: answer.status };
});

Then("it is told where to sign in", async ({ world }) => {
  const state = mcpOf(world);
  expect(state.status).toBe(401);
  const metadataUrl = /resource_metadata="([^"]+)"/.exec(state.challenge)?.[1];
  expect(metadataUrl).toBe(`${MCP_URL}/.well-known/oauth-protected-resource/mcp`);
  expect(state.challenge).toContain('scope="orders:read"');

  const api = await client();
  try {
    const metadata = await (await api.get(metadataUrl ?? "")).json();
    expect(metadata).toMatchObject({ resource: MCP, authorization_servers: [AUTH_URL] });
    const server = await (
      await api.get(`${metadata.authorization_servers[0]}/.well-known/oauth-authorization-server`)
    ).json();
    expect(server.registration_endpoint).toBe(`${AUTH_URL}/api/auth/oauth2/register`);
    state.endpoints = {
      authorize: server.authorization_endpoint,
      token: server.token_endpoint,
      register: server.registration_endpoint,
    };
  } finally {
    await api.dispose();
  }
});

When("it registers itself, and I sign in and allow it", async ({ page, world }) => {
  const state = mcpOf(world);
  const endpoints = state.endpoints;
  if (!endpoints) throw new Error("The client hasn't found the auth server.");
  const api = await client();
  let clientId = "";
  try {
    // As Cursor does: no application_type, no secret.
    const registered = await api.post(endpoints.register, {
      data: {
        client_name: "E2E MCP client",
        redirect_uris: [CALLBACK],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      },
    });
    expect(registered.status(), await registered.text()).toBe(201);
    clientId = (await registered.json()).client_id;
  } finally {
    await api.dispose();
  }

  const verifier = randomBytes(32).toString("base64url");
  const authorize = new URL(endpoints.authorize);
  authorize.search = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: CALLBACK,
    scope: "orders:read",
    state: "e2e-mcp",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    resource: MCP,
  }).toString();

  // The loopback redirect: answered here, so the code can be read from it.
  let callback: URL | undefined;
  await page.route(`${new URL(CALLBACK).origin}/**`, async (route) => {
    callback = new URL(route.request().url());
    await route.fulfill({ status: 200, body: "You can close this window." });
  });
  await page.goto(authorize.toString());
  const person = me(world);
  await submitSignIn(page, person.email, person.password);
  // It registered itself: the consent screen says the administrators didn't add it.
  await expect(page.getByText("Your administrators haven't added this app")).toBeVisible();
  await page.getByRole("button", { name: "Allow" }).click();
  await expect.poll(() => callback?.searchParams.get("code")).toBeTruthy();
  expect(callback?.searchParams.get("state")).toBe("e2e-mcp");

  const tokens = await client();
  try {
    const answer = await tokens.post(endpoints.token, {
      form: {
        grant_type: "authorization_code",
        code: callback?.searchParams.get("code") ?? "",
        redirect_uri: CALLBACK,
        client_id: clientId,
        code_verifier: verifier,
        resource: MCP,
      },
    });
    expect(answer.status(), await answer.text()).toBe(200);
    state.accessToken = (await answer.json()).access_token;
  } finally {
    await tokens.dispose();
  }
});

When("it calls the list_orders tool", async ({ world }) => {
  const state = mcpOf(world);
  const answer = await callMcp(state.accessToken, "tools/call", {
    name: "list_orders",
    arguments: {},
  });
  expect(answer.status).toBe(200);
  state.toolResult = answer.body;
});

Then("the tool answers with my orders, fetched for me by the MCP server", async ({ world }) => {
  const state = mcpOf(world);
  const result = (
    state.toolResult as { result?: { isError?: boolean; content?: { text: string }[] } }
  )?.result;
  expect(result?.isError).not.toBe(true);
  const orders = JSON.parse(result?.content?.[0]?.text ?? "{}") as {
    for?: string;
    actedBy?: { sub?: string };
    orders?: unknown[];
  };
  // Mine: the person the MCP client's token names.
  expect(orders.for).toBe(claimsOf(state.accessToken ?? "").sub);
  // Asked for by the MCP server's own client, which exchanged the token.
  expect(orders.actedBy?.sub).toBe(process.env.EXAMPLE_MCP_CLIENT_ID);
  expect(orders.orders).toHaveLength(3);
});

Then("the token I gave the MCP client is refused by the orders API", async ({ world }) => {
  const api = await client();
  try {
    const response = await api.get(ORDERS, {
      headers: { authorization: `Bearer ${mcpOf(world).accessToken}` },
    });
    // It's for the MCP server only: the orders API takes tokens meant for itself.
    expect(response.status()).toBe(401);
  } finally {
    await api.dispose();
  }
});
