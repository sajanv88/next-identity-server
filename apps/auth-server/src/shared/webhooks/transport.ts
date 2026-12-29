import type { LookupAddress } from "node:dns";
import { lookup } from "node:dns/promises";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { classifyHost, isPublicRoutableHost } from "@better-auth/core/utils/host";
import type { ServerEnv } from "@/shared/config/env";
import { SECURITY_EVENT_TYPE } from "./signing";

// One delivery, as RFC 8935 pushes it: the token as the body. The address is resolved once and
// the connection made to that address (a second lookup could answer differently), private
// addresses are refused, redirects aren't followed, and of the answer only the status is read,
// plus RFC 8935's `err` from a 400.

export type DeliveryResult =
  | { kind: "answered"; status: number; err?: string | undefined }
  | { kind: "unreachable" | "timeout" | "private-address" };

export type SendSecurityEvent = (url: string, token: string) => Promise<DeliveryResult>;

const TIMEOUT_MS = 10_000;
const MAX_ERROR_BYTES = 4096;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

const isLocalHost = (url: URL) =>
  LOCAL_HOSTS.has(url.hostname) ||
  url.hostname === "localtest.me" ||
  url.hostname.endsWith(".localtest.me");

// Names that only ever mean this machine or the local network; DNS is checked again on sending.
const isLocalName = (hostname: string) =>
  hostname === "localhost" ||
  hostname.endsWith(".localhost") ||
  hostname.endsWith(".local") ||
  hostname.endsWith(".internal");

/** https on a public address; outside production, this machine and *.localtest.me over http too. */
export function webhookUrlAllowed(value: string, env: Pick<ServerEnv, "isProduction">): boolean {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  if (url.username || url.password || url.hash) return false;
  if (!env.isProduction && isLocalHost(url)) {
    return url.protocol === "https:" || url.protocol === "http:";
  }
  if (url.protocol !== "https:" || isLocalName(url.hostname)) return false;
  const host = classifyHost(url.hostname);
  return host.literal === "fqdn" || host.kind === "public";
}

class PrivateAddress extends Error {}

async function addressesOf(url: URL, env: Pick<ServerEnv, "isProduction">) {
  const local = !env.isProduction && isLocalHost(url);
  const host = classifyHost(url.hostname);
  if (host.literal !== "fqdn") {
    if (host.kind !== "public" && !local) throw new PrivateAddress();
    return [{ address: host.canonical, family: host.literal === "ipv6" ? 6 : 4 }];
  }
  const addresses: LookupAddress[] = await lookup(url.hostname, { all: true, verbatim: true });
  if (addresses.length === 0) throw new Error("no addresses");
  if (!local && addresses.some((entry) => !isPublicRoutableHost(entry.address))) {
    throw new PrivateAddress();
  }
  return addresses;
}

async function errorCode(response: IncomingMessage): Promise<string | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response) {
    size += (chunk as Buffer).length;
    if (size > MAX_ERROR_BYTES) return undefined;
    chunks.push(chunk as Buffer);
  }
  try {
    const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const err = body && typeof body === "object" && "err" in body ? body.err : undefined;
    return typeof err === "string" ? err.slice(0, 64) : undefined;
  } catch {
    return undefined;
  }
}

export function webhookTransport(env: Pick<ServerEnv, "isProduction">): SendSecurityEvent {
  const sendOnce = sender(env);
  // A bound on the whole attempt, the DNS lookup included, so no receiver can hold up the round.
  return async (target, token) => {
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<DeliveryResult>((resolve) => {
      timer = setTimeout(() => resolve({ kind: "timeout" }), TIMEOUT_MS + 1_000);
    });
    try {
      return await Promise.race([sendOnce(target, token), deadline]);
    } finally {
      clearTimeout(timer);
    }
  };
}

function sender(env: Pick<ServerEnv, "isProduction">): SendSecurityEvent {
  return async (target, token) => {
    if (!webhookUrlAllowed(target, env)) return { kind: "private-address" };
    const url = new URL(target);
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    let addresses: LookupAddress[];
    try {
      addresses = await addressesOf(url, env);
    } catch (error) {
      return { kind: error instanceof PrivateAddress ? "private-address" : "unreachable" };
    }
    const [first] = addresses;
    if (!first) return { kind: "unreachable" };
    const send = url.protocol === "https:" ? httpsRequest : httpRequest;
    const body = Buffer.from(token, "utf8");
    return new Promise<DeliveryResult>((resolve) => {
      let answered = false;
      const outgoing = send(
        url,
        {
          method: "POST",
          agent: false,
          signal,
          headers: {
            "content-type": `application/${SECURITY_EVENT_TYPE}`,
            accept: "application/json",
            "content-length": body.length,
          },
          servername: isIP(url.hostname.replace(/^\[|\]$/g, "")) === 0 ? url.hostname : undefined,
          lookup: (_hostname, options, callback) => {
            if (options.all) callback(null, addresses);
            else callback(null, first.address, first.family);
          },
        },
        (response) => {
          answered = true;
          const status = response.statusCode ?? 0;
          if (status !== 400) {
            response.resume();
            resolve({ kind: "answered", status });
            return;
          }
          errorCode(response).then(
            (err) => resolve({ kind: "answered", status, err }),
            () => resolve({ kind: "answered", status }),
          );
        },
      );
      const failed = () => resolve({ kind: signal.aborted ? "timeout" : "unreachable" });
      outgoing.once("error", failed);
      outgoing.once("close", () => {
        if (!answered) failed();
      });
      outgoing.once("upgrade", (response, socket) => {
        answered = true;
        socket.destroy();
        resolve({ kind: "answered", status: response.statusCode ?? 101 });
      });
      outgoing.end(body);
    });
  };
}
