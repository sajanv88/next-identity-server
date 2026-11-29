// What an MCP server needs of nextidp, against the fake auth server: its protected resource
// metadata (RFC 9728) and the challenges that point at it, served by every adapter, and token
// exchange (RFC 8693) to call another API as the person.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import Fastify from "fastify";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  API_CLIENT_ID,
  API_CLIENT_SECRET,
  type FakeIssuer,
  fakeIssuer,
  ISSUER,
} from "../test/fake-issuer.js";
import { bearerChallenge } from "./access-token.js";
import type { IdpOptions } from "./config.js";
import { isIdpError, isTokenError } from "./errors.js";
import { idp as expressIdp } from "./express.js";
import { idp as fastifyIdp } from "./fastify.js";
import { idp as honoIdp } from "./hono.js";
import { createIdp } from "./idp.js";
import { idp as nextIdp } from "./next.js";
import { idp as nodeIdp } from "./node.js";

const MCP = "https://mcp.example.test/mcp";
const METADATA_URL = "https://mcp.example.test/.well-known/oauth-protected-resource/mcp";
const METADATA_PATH = "/.well-known/oauth-protected-resource/mcp";
const CRM = "https://crm.example.test";

let issuer: FakeIssuer;
const realFetch = globalThis.fetch;

beforeEach(async () => {
  issuer = await fakeIssuer();
  vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    return url.startsWith(ISSUER) ? issuer.fetch(input, init) : realFetch(input, init);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const options = (extra: IdpOptions = {}): IdpOptions => ({
  issuer: ISSUER,
  audience: MCP,
  clientId: API_CLIENT_ID,
  clientSecret: API_CLIENT_SECRET,
  resourceMetadata: { scopes: ["tools", "offline_access"], name: "Example MCP" },
  env: {},
  ...extra,
});

async function failure(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (isIdpError(error)) return error;
    throw error;
  }
  throw new Error("It succeeded.");
}

describe("protected resource metadata", () => {
  it("is off unless asked for, and says where it is and what it lists when it's on", () => {
    expect(createIdp(options({ resourceMetadata: undefined })).apiConfig().resourceMetadata).toBe(
      undefined,
    );
    expect(createIdp(options()).apiConfig().resourceMetadata).toEqual({
      url: METADATA_URL,
      path: METADATA_PATH,
      // offline_access isn't something to ask an MCP server for.
      scopes: ["tools"],
      name: "Example MCP",
    });
    expect(createIdp(options()).resourceMetadataDocument()).toEqual({
      resource: MCP,
      authorization_servers: [ISSUER],
      bearer_methods_supported: ["header"],
      scopes_supported: ["tools"],
      resource_name: "Example MCP",
    });
  });

  it("puts the well-known path between the host and the resource's path (RFC 9728 3.1)", () => {
    const at = (audience: string) =>
      createIdp(options({ audience, resourceMetadata: true })).apiConfig().resourceMetadata?.url;
    expect(at("https://mcp.example.test")).toBe(
      "https://mcp.example.test/.well-known/oauth-protected-resource",
    );
    expect(at("https://mcp.example.test/")).toBe(
      "https://mcp.example.test/.well-known/oauth-protected-resource",
    );
    expect(at("https://example.test/tools/mcp/")).toBe(
      "https://example.test/.well-known/oauth-protected-resource/tools/mcp",
    );
  });

  it("turns on from IDP_RESOURCE_METADATA, and refuses an audience that isn't a URL", async () => {
    const fromEnv = createIdp({
      env: {
        IDP_ISSUER: ISSUER,
        IDP_AUDIENCE: MCP,
        IDP_RESOURCE_METADATA: "true",
      },
    });
    expect(fromEnv.apiConfig().resourceMetadata?.url).toBe(METADATA_URL);
    const wrong = createIdp({
      env: { IDP_ISSUER: ISSUER, IDP_AUDIENCE: MCP, IDP_RESOURCE_METADATA: "yes" },
    });
    expect((await failure(Promise.resolve().then(() => wrong.apiConfig()))).message).toMatch(
      /IDP_RESOURCE_METADATA\) must be "true" or "false"/,
    );
    const urn = createIdp(options({ audience: "urn:example:mcp" }));
    expect((await failure(Promise.resolve().then(() => urn.apiConfig()))).message).toMatch(
      /audience \(IDP_AUDIENCE\) to be an http\(s\) URL/,
    );
  });

  it("answers GET, HEAD and a preflight at its path only, readable from any origin", async () => {
    const auth = createIdp(options());
    const ask = (method: string, path = METADATA_PATH) =>
      auth.resourceMetadataResponse(new Request(`https://mcp.example.test${path}`, { method }));

    const got = ask("GET");
    expect(got?.status).toBe(200);
    expect(got?.headers.get("access-control-allow-origin")).toBe("*");
    expect(await got?.json()).toMatchObject({ resource: MCP, authorization_servers: [ISSUER] });
    expect(await ask("HEAD")?.text()).toBe("");
    expect(ask("OPTIONS")?.status).toBe(204);
    expect(ask("POST")?.status).toBe(405);
    expect(ask("GET", "/.well-known/oauth-protected-resource")).toBeUndefined();
    expect(ask("GET", "/mcp")).toBeUndefined();
    expect(
      createIdp(options({ resourceMetadata: false })).resourceMetadataResponse(
        new Request(`https://mcp.example.test${METADATA_PATH}`),
      ),
    ).toBeUndefined();
  });
});

describe("challenges that point at the metadata", () => {
  it("names the metadata and the route's scopes without a token, and for a bad one", async () => {
    const auth = createIdp(options());
    const missing = await failure(auth.verifyBearer(undefined, { scopes: ["tools"] }));
    expect(isTokenError(missing) && bearerChallenge(missing)).toBe(
      `Bearer scope="tools", resource_metadata="${METADATA_URL}"`,
    );
    const bad = await failure(auth.verifyBearer("Bearer not-a-jwt", { scopes: ["tools"] }));
    expect(isTokenError(bad) && bearerChallenge(bad)).toMatch(
      new RegExp(
        `^Bearer error="invalid_token", .*scope="tools", resource_metadata="${METADATA_URL}"$`,
      ),
    );
  });

  it("answers a token without every scope with 403 insufficient_scope, naming them all", async () => {
    const auth = createIdp(options());
    const token = await issuer.accessToken({ scope: "tools" }, { aud: MCP });
    const refused = await failure(
      auth.verifyBearer(`Bearer ${token}`, { scopes: ["tools", "tools:write"] }),
    );
    expect(refused.code).toBe("insufficient_scope");
    const response = auth.tokenErrorResponse(refused);
    expect(response.status).toBe(403);
    expect(response.headers.get("www-authenticate")).toContain(
      `scope="tools tools:write", resource_metadata="${METADATA_URL}"`,
    );
  });

  it("hands the raw token over with a good one, for exchangeToken", async () => {
    const token = await issuer.accessToken({ scope: "tools" }, { aud: MCP });
    const checked = await createIdp(options()).verifyBearer(`Bearer ${token}`, {
      scopes: ["tools"],
    });
    expect(checked.raw).toBe(token);
  });
});

describe("each adapter serves the metadata", () => {
  const document = { resource: MCP, authorization_servers: [ISSUER] };

  it("Hono", async () => {
    const auth = honoIdp(options());
    const app = new Hono();
    app.use(auth.resourceMetadata());
    app.get("/mcp", (c) => c.text("tools"));
    expect(await (await app.request(METADATA_PATH)).json()).toMatchObject(document);
    expect(await (await app.request("/mcp")).text()).toBe("tools");
  });

  it("Next.js", async () => {
    const { GET } = nextIdp(options()).resourceMetadata();
    expect(await GET(new Request(`https://mcp.example.test${METADATA_PATH}`)).json()).toMatchObject(
      document,
    );
    expect(
      GET(new Request("https://mcp.example.test/.well-known/oauth-protected-resource/x")).status,
    ).toBe(404);
  });

  it("Fastify, beside routes under a prefix", async () => {
    const auth = fastifyIdp(options());
    const app = Fastify();
    await app.register(auth.resourceMetadata());
    await app.register(
      async (scoped) => {
        scoped.get("/mcp", async () => "tools");
      },
      { prefix: "/api" },
    );
    const metadata = await app.inject({ method: "GET", url: METADATA_PATH });
    expect(metadata.statusCode).toBe(200);
    expect(metadata.json()).toMatchObject(document);
    expect((await app.inject({ method: "GET", url: "/api/mcp" })).body).toBe("tools");
    await app.close();
  });

  async function served(handler: (req: IncomingMessage, res: ServerResponse) => void) {
    const server: Server = createServer(handler);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const metadata = await realFetch(`${base}${METADATA_PATH}`);
      const other = await realFetch(`${base}/mcp`);
      return { metadata: await metadata.json(), other: await other.text() };
    } finally {
      server.close();
    }
  }

  it("Express-style middleware", async () => {
    const middleware = expressIdp(options()).resourceMetadata();
    expect(await served((req, res) => middleware(req, res, () => res.end("tools")))).toMatchObject({
      metadata: document,
      other: "tools",
    });
  });

  it("Node's own server", async () => {
    const auth = nodeIdp(options());
    expect(
      await served(async (req, res) => {
        if (await auth.resourceMetadata(req, res)) return;
        res.end("tools");
      }),
    ).toMatchObject({ metadata: document, other: "tools" });
  });
});

describe("exchangeToken", () => {
  const exchanges = () =>
    issuer
      .calls("/token")
      .map((call) => new URLSearchParams(call.body))
      .filter(
        (form) => form.get("grant_type") === "urn:ietf:params:oauth:grant-type:token-exchange",
      );

  it("trades the token it was sent for one for the API, with its own credentials", async () => {
    const auth = createIdp(options());
    const subject = await issuer.accessToken({ scope: "tools crm:read" }, { aud: MCP });
    const token = await auth.exchangeToken({
      subjectToken: subject,
      resource: CRM,
      scopes: ["crm:read"],
    });
    expect(token).toEqual(expect.any(String));
    const [form] = exchanges();
    expect(Object.fromEntries(form ?? [])).toEqual({
      grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
      subject_token: subject,
      subject_token_type: "urn:ietf:params:oauth:token-type:access_token",
      requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
      resource: CRM,
      scope: "crm:read",
    });
    expect(issuer.calls("/token")[0]?.headers.get("authorization")).toBe(
      `Basic ${btoa(`${API_CLIENT_ID}:${API_CLIENT_SECRET}`)}`,
    );
  });

  it("keeps each token per subject, API and scopes, sharing one request between calls", async () => {
    const auth = createIdp(options());
    const one = await issuer.accessToken({ scope: "tools crm:read" }, { aud: MCP });
    const two = await issuer.accessToken({ sub: "user-2", scope: "tools crm:read" }, { aud: MCP });
    const [a, b] = await Promise.all([
      auth.exchangeToken({ subjectToken: one, resource: CRM }),
      auth.exchangeToken({ subjectToken: one, resource: CRM }),
    ]);
    expect(a).toBe(b);
    expect(await auth.exchangeToken({ subjectToken: one, resource: CRM })).toBe(a);
    expect(await auth.exchangeToken({ subjectToken: two, resource: CRM })).not.toBe(a);
    expect(
      await auth.exchangeToken({ subjectToken: one, resource: CRM, scopes: ["crm:read"] }),
    ).not.toBe(a);
    expect(await auth.exchangeToken({ subjectToken: one, resource: CRM, fresh: true })).not.toBe(a);
    expect(exchanges()).toHaveLength(4);
  });

  it("asks again once the token it came from is about to expire", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const auth = createIdp(options());
    // 90 seconds left: the exchanged token is kept until 60 seconds before that.
    const subject = await issuer.accessToken({ scope: "tools" }, { aud: MCP, exp: "90s" });
    const first = await auth.exchangeToken({ subjectToken: subject, resource: CRM });
    vi.setSystemTime(Date.now() + 20_000);
    expect(await auth.exchangeToken({ subjectToken: subject, resource: CRM })).toBe(first);
    vi.setSystemTime(Date.now() + 15_000);
    expect(await auth.exchangeToken({ subjectToken: subject, resource: CRM })).not.toBe(first);
  });

  it("throws token_exchange_failed on a refusal, and doesn't keep it", async () => {
    const auth = createIdp(options());
    const subject = await issuer.accessToken({ scope: "tools" }, { aud: MCP });
    const refused = await failure(
      auth.exchangeToken({ subjectToken: subject, resource: "https://forbidden.example.test" }),
    );
    expect(refused).toMatchObject({ code: "token_exchange_failed", status: 400 });
    expect(refused.message).toContain("invalid_target");
    expect(refused.message).not.toContain(subject);
    await failure(
      auth.exchangeToken({ subjectToken: subject, resource: "https://forbidden.example.test" }),
    );
    expect(exchanges()).toHaveLength(2);
  });

  it("needs a confidential client: clientId and clientSecret", async () => {
    const auth = createIdp(options({ clientSecret: undefined }));
    const error = await failure(auth.exchangeToken({ subjectToken: "t", resource: CRM }));
    expect(error.code).toBe("misconfigured");
    expect(error.message).toContain("clientSecret (IDP_CLIENT_SECRET) is required");
  });
});
