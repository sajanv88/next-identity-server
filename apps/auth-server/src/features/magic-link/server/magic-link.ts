import "server-only";
import { authErrorKey } from "@/shared/auth/auth-errors";
import type { AuthCaller } from "@/shared/auth/endpoint";
import type { ErrorKey } from "@/shared/i18n/messages";

/**
 * Asks for a sign-in link. Whatever the address, the answer is the same: Better Auth answers
 * alike, and the server sends nothing to unknown addresses or accounts with two-factor on.
 */
export async function requestMagicLink(
  call: AuthCaller,
  input: { email: string; callbackURL: string; errorCallbackURL: string },
): Promise<{ kind: "sent" } | { kind: "failed"; message: ErrorKey }> {
  const result = await call({ path: "/sign-in/magic-link", body: input });
  if (result.ok) return { kind: "sent" };
  return { kind: "failed", message: authErrorKey(result.error, "linkNotSent") };
}
