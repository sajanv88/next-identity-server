// Receiving webhooks: the shared vectors (tokens Next-Identity Server signed, and ones it must
// refuse), the core's route handler, and each adapter against the real framework.
import "reflect-metadata";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { Controller, HttpCode, Module, Post, UseGuards } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import express from "express";
import Fastify from "fastify";
import { Hono } from "hono";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { isIdpError } from "./errors.js";
import { idp as expressIdp } from "./express.js";
import { idp as fastifyIdp } from "./fastify.js";
import { idp as honoIdp } from "./hono.js";
import { createIdp } from "./idp.js";
import { CurrentWebhook, IdpModule, Public, WebhookGuard } from "./nestjs.js";
import type { WebhookEvent } from "./webhook.js";

type Vector = { name: string; token: string };
const vectors = JSON.parse(
  readFileSync(new URL("../test/webhook-vectors.json", import.meta.url), "utf8"),
) as {
  issuer: string;
  clientId: string;
  now: number;
  maxAge: number;
  jwks: { keys: unknown[] };
  valid: (Vector & { type: string; uri: string; jti: string; payload: Record<string, unknown> })[];
  invalid: (Vector & { err: string })[];
};
const [created] = vectors.valid;
if (!created) throw new Error("no vectors");

const realFetch = globalThis.fetch;
let keysDown = false;

/** The issuer that signed the vectors: its discovery document and its keys. */
function stubFetch() {
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.startsWith(vectors.issuer)) return realFetch(input, init);
    if (url.endsWith("/.well-known/openid-configuration")) {
      return Response.json({
        issuer: vectors.issuer,
        authorization_endpoint: `${vectors.issuer}/authorize`,
        token_endpoint: `${vectors.issuer}/token`,
        jwks_uri: `${vectors.issuer}/jwks`,
      });
    }
    if (url.endsWith("/jwks")) {
      return keysDown ? new Response(null, { status: 503 }) : Response.json(vectors.jwks);
    }
    return new Response(null, { status: 404 });
  });
}

const settings = { issuer: vectors.issuer, clientId: vectors.clientId, env: {} };

const post = (token: string, type = "application/secevent+jwt") =>
  new Request("https://billing.example.com/identity-events", {
    method: "POST",
    headers: { "content-type": type },
    body: token,
  });

beforeEach(() => {
  keysDown = false;
  stubFetch();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(vectors.now * 1000);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("verifyWebhook", () => {
  it.each(vectors.valid)("takes $name, signed by the server", async (vector) => {
    const event = await createIdp(settings).verifyWebhook(post(vector.token));
    expect(event).toMatchObject({
      type: vector.type,
      uri: vector.uri,
      jti: vector.jti,
      payload: vector.payload,
      txn: undefined,
    });
  });

  it.each(vectors.invalid)("refuses one $name with $err", async (vector) => {
    const error = await createIdp(settings)
      .verifyWebhook(post(vector.token))
      .catch((caught: unknown) => caught);
    expect(isIdpError(error) && error.code).toBe("invalid_webhook");
    expect(isIdpError(error) && error.webhookError).toBe(vector.err);
  });

  it("refuses another content type, and an old token unless maxAge allows it", async () => {
    const auth = createIdp(settings);
    await expect(auth.verifyWebhook(post(created.token, "application/jwt"))).rejects.toMatchObject({
      webhookError: "invalid_request",
    });
    vi.setSystemTime((vectors.now + 600) * 1000);
    await expect(auth.verifyWebhook(post(created.token))).rejects.toMatchObject({
      webhookError: "invalid_request",
    });
    expect((await auth.verifyWebhook(post(created.token), { maxAge: 3600 })).jti).toBe(created.jti);
  });

  it("stops reading a body past 64 KB, even without a Content-Length", async () => {
    const chunk = new TextEncoder().encode("a".repeat(16 * 1024));
    let sent = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += chunk.byteLength;
        controller.enqueue(chunk);
      },
    });
    const request = new Request("https://billing.example.com/identity-events", {
      method: "POST",
      headers: { "content-type": "application/secevent+jwt" },
      body: endless,
      duplex: "half",
    } as RequestInit);
    await expect(createIdp(settings).verifyWebhook(request)).rejects.toMatchObject({
      webhookError: "invalid_request",
    });
    expect(sent).toBeLessThan(128 * 1024);
  });

  it("can't check one while the issuer's keys can't be fetched", async () => {
    keysDown = true;
    await expect(createIdp(settings).verifyWebhook(post(created.token))).rejects.toMatchObject({
      code: "discovery_failed",
    });
  });

  it("needs the issuer and the service's client ID", () => {
    expect(() => createIdp({ issuer: vectors.issuer, env: {} }).webhookConfig()).toThrow(
      /clientId \(IDP_CLIENT_ID\)/,
    );
  });
});

describe("webhook(): the route handler", () => {
  const silent = { ...settings, onError: () => undefined };

  it("answers 202 once the handler has it, and RFC 8935's 400 for a refusal", async () => {
    const seen: WebhookEvent[] = [];
    const route = createIdp(silent).webhook((event) => {
      seen.push(event);
    });
    const taken = await route(post(created.token));
    expect(taken.status).toBe(202);
    expect(seen.map((event) => event.type)).toEqual(["user.created"]);

    const [wrongAudience] = vectors.invalid;
    const refused = await route(post(wrongAudience?.token ?? ""));
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({
      err: "invalid_audience",
      description: expect.any(String),
    });
    expect(seen).toHaveLength(1);
  });

  it("answers 500 when the handler throws, 503 without keys, and 405 to anything but a POST", async () => {
    const route = createIdp(silent).webhook(() => {
      throw new Error("the database is down");
    });
    expect((await route(post(created.token))).status).toBe(500);
    keysDown = true;
    expect((await createIdp(silent).webhook(() => undefined)(post(created.token))).status).toBe(
      503,
    );
    const get = await route(new Request("https://billing.example.com/identity-events"));
    expect(get.status).toBe(405);
    expect(get.headers.get("allow")).toBe("POST");
  });
});

describe("the adapters", () => {
  const [refusal] = vectors.invalid;
  if (!refusal) throw new Error("no refusals");

  const send = (url: string, token: string) =>
    realFetch(url, {
      method: "POST",
      headers: { "content-type": "application/secevent+jwt" },
      body: token,
    });

  it("Express: a route, beside a JSON body parser", async () => {
    const seen: string[] = [];
    const auth = expressIdp(settings);
    const app = express();
    app.use(express.json());
    app.post(
      "/identity-events",
      auth.webhook((event) => void seen.push(event.type)),
    );
    const server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      expect((await send(`${base}/identity-events`, created.token)).status).toBe(202);
      const refused = await send(`${base}/identity-events`, refusal.token);
      expect(refused.status).toBe(400);
      expect(await refused.json()).toMatchObject({ err: refusal.err });
      expect(seen).toEqual(["user.created"]);
    } finally {
      server.close();
    }
  });

  it("Hono: a route", async () => {
    const seen: string[] = [];
    const app = new Hono();
    app.post(
      "/identity-events",
      honoIdp(settings).webhook((event) => void seen.push(event.type)),
    );
    const taken = await app.request("/identity-events", {
      method: "POST",
      headers: { "content-type": "application/secevent+jwt" },
      body: created.token,
    });
    expect(taken.status).toBe(202);
    expect(seen).toEqual(["user.created"]);
  });

  it("Fastify: a plugin with the route, which reads the body itself", async () => {
    const seen: string[] = [];
    const app = Fastify();
    await app.register(
      fastifyIdp(settings).webhook("/identity-events", (event) => void seen.push(event.type)),
    );
    try {
      const inject = (token: string, type = "application/secevent+jwt") =>
        app.inject({
          method: "POST",
          url: "/identity-events",
          headers: { "content-type": type },
          payload: token,
        });
      expect((await inject(created.token)).statusCode).toBe(202);
      const refused = await inject(refusal.token);
      expect(refused.statusCode).toBe(400);
      expect(refused.json()).toMatchObject({ err: refusal.err });
      expect((await inject(JSON.stringify({ hello: 1 }), "application/json")).json()).toMatchObject(
        { err: "invalid_request" },
      );
      expect(seen).toEqual(["user.created"]);
    } finally {
      await app.close();
    }
  });

  describe("NestJS: WebhookGuard and @CurrentWebhook()", () => {
    let app: Awaited<ReturnType<typeof NestFactory.create>>;
    let base: string;
    const seen: string[] = [];

    // Decorators applied as calls: this file isn't compiled with decorator support.
    class EventsController {
      receive(event: WebhookEvent) {
        seen.push(event.type);
      }
    }
    const receive = Object.getOwnPropertyDescriptor(
      EventsController.prototype,
      "receive",
    ) as PropertyDescriptor;
    Controller("identity-events")(EventsController);
    Post()(EventsController.prototype, "receive", receive);
    HttpCode(202)(EventsController.prototype, "receive", receive);
    Public()(EventsController.prototype, "receive", receive);
    UseGuards(WebhookGuard)(EventsController.prototype, "receive", receive);
    CurrentWebhook()(EventsController.prototype, "receive", 0);

    class AppModule {}
    Module({
      imports: [IdpModule.forRoot({ ...settings, audience: "https://billing.example.com" })],
      controllers: [EventsController],
    })(AppModule);

    beforeAll(async () => {
      app = await NestFactory.create(AppModule, { logger: false });
      await app.listen(0, "127.0.0.1");
      base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
    });

    afterAll(async () => {
      await app.close();
    });

    it("takes a webhook, and answers a refusal with RFC 8935's 400", async () => {
      expect((await send(`${base}/identity-events`, created.token)).status).toBe(202);
      const refused = await send(`${base}/identity-events`, refusal.token);
      expect(refused.status).toBe(400);
      expect(await refused.json()).toMatchObject({ err: refusal.err });
      expect(seen).toEqual(["user.created"]);
    });
  });
});
