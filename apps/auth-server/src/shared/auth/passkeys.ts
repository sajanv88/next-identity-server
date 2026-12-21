import { passkey } from "@better-auth/passkey";
import type { BetterAuthPlugin } from "better-auth";
import {
  APIError,
  createAuthEndpoint,
  createAuthMiddleware,
  getSessionFromCtx,
} from "better-auth/api";
import * as v from "valibot";
import type { ServerEnv } from "@/shared/config/env";

const ENROLLMENT_MINUTES = 5;
const ENROLLMENT_PATHS = ["/passkey/generate-register-options", "/passkey/verify-registration"];
export const PASSKEY_ENROLLMENT_REFUSED = "PASSKEY_ENROLLMENT_NOT_ALLOWED";

const enrollmentIdentifier = (sessionId: string) => `passkey-enrollment:${sessionId}`;

const EnrollmentSchema = v.object({
  sessionId: v.pipe(v.string(), v.uuid()),
  userId: v.pipe(v.string(), v.uuid()),
});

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
    passkeyEnrollmentGate(),
  ];
}

/**
 * A session alone can't add a passkey, or a stolen cookie would leave its thief a lasting way in.
 * The server grants one session a few minutes to add one passkey, after checking the password
 * itself (`allowPasskeyEnrollment`, server only); the plugin's endpoints refuse anything else.
 */
function passkeyEnrollmentGate() {
  return {
    id: "passkey-enrollment-gate",
    endpoints: {
      allowPasskeyEnrollment: createAuthEndpoint.serverOnly(
        { method: "POST", body: EnrollmentSchema },
        async (ctx) => {
          const { sessionId, userId } = ctx.body;
          const identifier = enrollmentIdentifier(sessionId);
          await ctx.context.internalAdapter.deleteVerificationByIdentifier(identifier);
          await ctx.context.internalAdapter.createVerificationValue({
            identifier,
            value: userId,
            expiresAt: new Date(Date.now() + ENROLLMENT_MINUTES * 60_000),
          });
          return ctx.json({ expiresInMinutes: ENROLLMENT_MINUTES });
        },
      ),
    },
    hooks: {
      before: [
        {
          matcher: (ctx) => ENROLLMENT_PATHS.includes(ctx.path ?? ""),
          handler: createAuthMiddleware(async (ctx) => {
            const session = await getSessionFromCtx(ctx);
            if (!session) return;
            const grant = await ctx.context.internalAdapter.findVerificationValue(
              enrollmentIdentifier(session.session.id),
            );
            if (!grant || grant.value !== session.user.id || grant.expiresAt <= new Date()) {
              throw new APIError("FORBIDDEN", {
                code: PASSKEY_ENROLLMENT_REFUSED,
                message: "Confirm your password before adding a passkey.",
              });
            }
          }),
        },
      ],
      after: [
        {
          matcher: (ctx) => ctx.path === "/passkey/verify-registration",
          handler: createAuthMiddleware(async (ctx) => {
            const session = ctx.context.session ?? (await getSessionFromCtx(ctx));
            if (!session || ctx.context.returned instanceof Error) return;
            await ctx.context.internalAdapter.deleteVerificationByIdentifier(
              enrollmentIdentifier(session.session.id),
            );
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin;
}

/** The options call is public and writes a challenge each time; adding one is rarer still. */
export const PASSKEY_RATE_LIMITS = {
  "/passkey/generate-authenticate-options": { window: 60, max: 20 },
  "/passkey/verify-authentication": { window: 60, max: 10 },
  "/passkey/generate-register-options": { window: 5 * 60, max: 5 },
  "/passkey/verify-registration": { window: 5 * 60, max: 5 },
};
