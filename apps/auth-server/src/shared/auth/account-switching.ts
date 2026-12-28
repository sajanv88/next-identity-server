import "server-only";
import { SWITCH_APP_QUERY } from "./activity";
import type { AuthCaller, EndpointResult } from "./endpoint";

// The accounts a browser remembers (remembered-accounts.ts), for the server actions that
// switch to one or remove one. The page posts a session's id; its token is found again here,
// among this browser's own signed cookies, and never reaches the page.

export type RememberedAccount = {
  sessionId: string;
  token: string;
  user: { id: string; name: string; email: string; image: string | null };
};

const text = (value: unknown) => (typeof value === "string" ? value : undefined);

function accountOf(entry: unknown): RememberedAccount | undefined {
  const { session, user } = (entry ?? {}) as { session?: unknown; user?: unknown };
  const s = (session ?? {}) as Record<string, unknown>;
  const u = (user ?? {}) as Record<string, unknown>;
  const [sessionId, token, id, email] = [text(s.id), text(s.token), text(u.id), text(u.email)];
  if (!sessionId || !token || !id || !email) return undefined;
  return {
    sessionId,
    token,
    user: { id, name: text(u.name) ?? "", email, image: text(u.image) ?? null },
  };
}

/** The plugin's list of device sessions, as accounts. */
export function parseDeviceSessions(data: unknown): RememberedAccount[] {
  if (!Array.isArray(data)) return [];
  return (data as unknown[])
    .map(accountOf)
    .filter((account): account is RememberedAccount => account !== undefined);
}

/** One per person, each with a session that hasn't ended (the plugin's list). */
export async function rememberedAccounts(call: AuthCaller): Promise<RememberedAccount[]> {
  const result = await call({ path: "/multi-session/list-device-sessions", method: "GET" });
  return result.ok ? parseDeviceSessions(result.data) : [];
}

async function tokenOf(call: AuthCaller, sessionId: string): Promise<string | undefined> {
  return (await rememberedAccounts(call)).find((account) => account.sessionId === sessionId)?.token;
}

/**
 * Makes a remembered account the active one. Undefined when this browser doesn't remember that
 * session. `appQuery` is the app's signed request the switch is for, for the activity log.
 */
export async function switchAccount(
  call: AuthCaller,
  sessionId: string,
  appQuery?: string,
): Promise<EndpointResult | undefined> {
  const token = await tokenOf(call, sessionId);
  if (!token) return undefined;
  return call({
    path: "/multi-session/set-active",
    body: { sessionToken: token, ...(appQuery ? { [SWITCH_APP_QUERY]: appQuery } : {}) },
  });
}

/** Signs one remembered account out; the next one becomes active if it was. */
export async function removeAccount(call: AuthCaller, sessionId: string): Promise<boolean> {
  const token = await tokenOf(call, sessionId);
  if (!token) return false;
  return (await call({ path: "/multi-session/revoke", body: { sessionToken: token } })).ok;
}
