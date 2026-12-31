import { createAuthEndpoint } from "@better-auth/core/api";
import type { BetterAuthPlugin } from "better-auth";
import { type JwtOptions, resolveSigningKey } from "better-auth/plugins/jwt";
import { SignJWT } from "jose";
import * as v from "valibot";

// A delivery is a Security Event Token (RFC 8417), signed with the keys ID and access tokens
// use, so a receiver checks it against the JWKS it already trusts. No `exp`, as RFC 8417 says:
// a receiver refuses an `iat` older than it allows, and each retry is signed again.

export const SECURITY_EVENT_TYPE = "secevent+jwt";

const SignSchema = v.object({
  audience: v.pipe(v.string(), v.minLength(1)),
  jti: v.pipe(v.string(), v.uuid()),
  events: v.record(v.string(), v.record(v.string(), v.unknown())),
});

export type SecurityEvent = v.InferOutput<typeof SignSchema>;

/** The server-only endpoint that signs one; never reachable over HTTP. */
export function securityEventSigning(issuer: string, jwtOptions: JwtOptions) {
  return {
    id: "security-event-signing",
    endpoints: {
      signSecurityEvent: createAuthEndpoint.serverOnly(
        { method: "POST", body: SignSchema },
        async (ctx) => {
          const key = await resolveSigningKey(ctx, jwtOptions);
          if (!key) throw new Error("no signing key");
          const token = await new SignJWT({ events: ctx.body.events })
            .setProtectedHeader({ alg: key.alg, kid: key.kid, typ: SECURITY_EVENT_TYPE })
            .setIssuer(issuer)
            .setAudience(ctx.body.audience)
            .setJti(ctx.body.jti)
            .setIssuedAt()
            .sign(key.privateKey);
          return ctx.json({ token });
        },
      ),
    },
  } satisfies BetterAuthPlugin;
}
