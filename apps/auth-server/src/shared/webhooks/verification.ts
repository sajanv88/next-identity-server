import { randomBytes } from "node:crypto";
import type { SecurityEvent } from "./signing";
import type { SendSecurityEvent } from "./transport";

// Shared Signals' verification event: sent when an admin adds a webhook, and on "Send a test
// event", straight away rather than queued, so the admin sees the receiver's answer.

export const VERIFICATION_EVENT_TYPE =
  "https://schemas.openid.net/secevent/ssf/event-type/verification";

export type VerificationResult =
  | { ok: true; status: number }
  | {
      ok: false;
      /** The HTTP status, or null when nothing answered. */
      status: number | null;
      problem: "refused" | "unreachable" | "timeout" | "private-address";
    };

export async function sendVerificationEvent(
  deps: { sign: (event: SecurityEvent) => Promise<string>; send: SendSecurityEvent },
  target: { clientId: string; url: string },
): Promise<VerificationResult> {
  const token = await deps.sign({
    audience: target.clientId,
    jti: crypto.randomUUID(),
    events: { [VERIFICATION_EVENT_TYPE]: { state: randomBytes(16).toString("base64url") } },
  });
  const result = await deps.send(target.url, token);
  if (result.kind !== "answered") return { ok: false, status: null, problem: result.kind };
  if (result.status >= 200 && result.status < 300) return { ok: true, status: result.status };
  return { ok: false, status: result.status, problem: "refused" };
}
