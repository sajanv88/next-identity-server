import { passkey } from "@better-auth/passkey";
import type { ServerEnv } from "@/shared/config/env";

/**
 * Passkeys, when PASSKEYS is on: discoverable credentials with user verification, so one is two
 * factors and sign-in asks for no email first. Only this server's own origin may use them.
 */
export function passkeyPlugins(env: ServerEnv) {
  if (!env.passkeys) return [];
  return [
    passkey({
      rpID: env.passkeys.rpId,
      rpName: env.appName,
      origin: env.betterAuthUrl,
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
    }),
  ];
}

/** The options call is public and writes a challenge each time; adding one is rarer still. */
export const PASSKEY_RATE_LIMITS = {
  "/passkey/generate-authenticate-options": { window: 60, max: 20 },
  "/passkey/verify-authentication": { window: 60, max: 10 },
  "/passkey/generate-register-options": { window: 5 * 60, max: 5 },
  "/passkey/verify-registration": { window: 5 * 60, max: 5 },
};
