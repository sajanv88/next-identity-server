import { extendOAuthProvider } from "@better-auth/oauth-provider";
import { type Executor, sessionEvidence } from "@repo/db";
import type { BetterAuthPlugin, GenericEndpointContext } from "better-auth";

// How each session signed in, recorded when it's created and put in ID tokens as `auth_methods`
// (RFC 8176's values where one fits; `email` for a link sent by email), with `sso_org` when it
// came through an organization's identity provider. Not `amr`, which the OAuth plugin owns.

const TWO_FACTOR = ["pwd", "otp", "mfa"];

const METHODS_BY_PATH: Record<string, string[]> = {
  "/sign-in/email": ["pwd"],
  "/sign-up/email": ["pwd"],
  "/change-password": ["pwd"],
  "/two-factor/verify-totp": TWO_FACTOR,
  "/two-factor/verify-otp": TWO_FACTOR,
  "/two-factor/verify-backup-code": ["pwd", "mfa"],
  "/passkey/verify-authentication": ["pop", "mfa"],
  "/magic-link/verify": ["email"],
  "/verify-email": ["email"],
  "/callback/:id": ["fed"],
  "/oauth2/callback/:providerId": ["fed"],
  "/sso/callback/:providerId": ["fed"],
  "/sso/saml2/sp/acs/:providerId": ["fed"],
};

/**
 * The methods a new session for `userId` gets from the request creating it. A session that
 * replaces this browser's own for the same person (a password change, two-factor turned on)
 * keeps what that one had proven; another person's proves nothing for this one.
 */
export function authMethodsOf(
  ctx: GenericEndpointContext | null,
  userId: string,
): string | undefined {
  const current = ctx?.context.session?.session as
    | { userId?: unknown; authMethods?: unknown }
    | undefined;
  const previous = current?.userId === userId ? current.authMethods : undefined;
  const methods = new Set([
    ...(typeof previous === "string" ? previous.split(" ").filter(Boolean) : []),
    ...(METHODS_BY_PATH[ctx?.path ?? ""] ?? []),
  ]);
  return methods.size > 0 ? [...methods].join(" ") : undefined;
}

/** `auth_methods` and `sso_org` in ID tokens, from the session they're issued for. */
export function authMethodClaims(database: Executor): BetterAuthPlugin {
  return {
    id: "auth-method-claims",
    init(ctx) {
      extendOAuthProvider(ctx, {
        claims: {
          idToken: async ({ sessionId }) => {
            const evidence = sessionId ? await sessionEvidence(database, sessionId) : undefined;
            if (!evidence) return {};
            return {
              ...(evidence.authMethods.length > 0 ? { auth_methods: evidence.authMethods } : {}),
              ...(evidence.ssoOrganizationId ? { sso_org: evidence.ssoOrganizationId } : {}),
            };
          },
        },
      });
    },
  };
}
