import type { ClientOrigin } from "@repo/db";
import type { ReturnDestination, SelfRegistration } from "../types";

/** Loopback hosts, as `URL.host` writes them, without the port. */
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Where the browser goes after Allow or Deny: the app's redirect URI, as the consent screen
 * names it. A site by its host, an app on this device by its loopback address, a native app by
 * the scheme of the links it opens. Undefined when it isn't a URL (the signed query vouches
 * for it, so that's never expected).
 */
export function returnDestination(redirectUri: string | null): ReturnDestination | undefined {
  if (!redirectUri || !URL.canParse(redirectUri)) return undefined;
  const url = new URL(redirectUri);
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return { kind: "app", scheme: url.protocol.slice(0, -1) };
  }
  if (LOOPBACK.has(url.hostname)) return { kind: "this-device", host: url.host };
  return { kind: "site", host: url.host };
}

/** The host a discovered client's metadata document is on: its client_id is that URL. */
export function discoveredFrom(clientId: string): string | undefined {
  return URL.canParse(clientId) ? new URL(clientId).host : undefined;
}

/** How a client the admins didn't add came to be here, or undefined for one they did. */
export function selfRegistration(client: {
  clientId: string;
  origin: ClientOrigin;
}): SelfRegistration | undefined {
  if (client.origin === "registration") return { kind: "registration" };
  if (client.origin !== "metadata-document") return undefined;
  const host = discoveredFrom(client.clientId);
  return host ? { kind: "document", host } : { kind: "registration" };
}
