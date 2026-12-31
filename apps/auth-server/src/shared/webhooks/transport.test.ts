import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { webhookTransport, webhookUrlAllowed } from "./transport";

const production = { isProduction: true };
const development = { isProduction: false };

describe("which webhook URLs are allowed", () => {
  it("takes https on a public host in production, and nothing private", () => {
    expect(webhookUrlAllowed("https://billing.example.com/events", production)).toBe(true);
    expect(webhookUrlAllowed("https://203.0.113.9/events", production)).toBe(false);
    expect(webhookUrlAllowed("https://8.8.8.8/events", production)).toBe(true);
    for (const url of [
      "http://billing.example.com/events",
      "https://127.0.0.1/events",
      "https://10.1.2.3/events",
      "https://[::1]/events",
      "https://localhost/events",
      "https://user:secret@billing.example.com/events",
      "https://billing.example.com/events#fragment",
      "ftp://billing.example.com/events",
      "not a url",
    ]) {
      expect(webhookUrlAllowed(url, production), url).toBe(false);
    }
  });

  it("takes this machine and *.localtest.me over http outside production", () => {
    expect(webhookUrlAllowed("http://localhost:3004/events", development)).toBe(true);
    expect(webhookUrlAllowed("http://mcp.localtest.me:3004/events", development)).toBe(true);
    expect(webhookUrlAllowed("http://billing.example.com/events", development)).toBe(false);
  });
});

describe("sending one", () => {
  let close: (() => Promise<void>) | undefined;

  afterEach(async () => {
    await close?.();
    close = undefined;
  });

  async function receiver(answer: (request: IncomingMessage, response: ServerResponse) => void) {
    const received: { method: string | undefined; type: string | undefined; body: string }[] = [];
    const server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        received.push({
          method: request.method,
          type: request.headers["content-type"],
          body: Buffer.concat(chunks).toString("utf8"),
        });
        answer(request, response);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    close = () => new Promise((resolve) => server.close(() => resolve()));
    const { port } = server.address() as AddressInfo;
    return { url: `http://localhost:${port}/events`, received };
  }

  it("posts the token as a secevent+jwt body and reads the status", async () => {
    const { url, received } = await receiver((_, response) => {
      response.writeHead(202).end();
    });
    expect(await webhookTransport(development)(url, "a.b.c")).toEqual({
      kind: "answered",
      status: 202,
    });
    expect(received).toEqual([{ method: "POST", type: "application/secevent+jwt", body: "a.b.c" }]);
  });

  it("reads RFC 8935's error from a 400, and doesn't follow a redirect", async () => {
    const answers = [
      (response: ServerResponse) =>
        response
          .writeHead(400, { "content-type": "application/json" })
          .end(JSON.stringify({ err: "invalid_key", description: "unknown kid" })),
      (response: ServerResponse) =>
        response.writeHead(302, { location: "http://169.254.169.254/" }).end(),
    ];
    const { url, received } = await receiver((_, response) => answers.shift()?.(response));
    const send = webhookTransport(development);
    expect(await send(url, "a.b.c")).toEqual({ kind: "answered", status: 400, err: "invalid_key" });
    expect(await send(url, "a.b.c")).toEqual({ kind: "answered", status: 302 });
    expect(received).toHaveLength(2);
  });

  it("settles at once when a receiver switches protocols or hangs up", async () => {
    const answers = [
      (request: IncomingMessage) =>
        request.socket.write(
          "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n",
        ),
      (request: IncomingMessage) => request.socket.destroy(),
    ];
    const { url } = await receiver((request) => answers.shift()?.(request));
    const send = webhookTransport(development);
    expect(await send(url, "a.b.c")).toEqual({ kind: "answered", status: 101 });
    expect(await send(url, "a.b.c")).toEqual({ kind: "unreachable" });
  }, 3_000);

  it("refuses this machine in production, and says when nothing answers", async () => {
    const { url, received } = await receiver((_, response) => response.writeHead(202).end());
    expect(await webhookTransport(production)(url, "a.b.c")).toEqual({ kind: "private-address" });
    expect(received).toEqual([]);
    await close?.();
    close = undefined;
    expect(await webhookTransport(development)(url, "a.b.c")).toEqual({ kind: "unreachable" });
  });
});
