import { passkey } from "@better-auth/passkey";
import { type Executor, passkeysForOtherRpIds } from "@repo/db";
import type { BetterAuthPlugin } from "better-auth";
import {
  APIError,
  createAuthEndpoint,
  createAuthMiddleware,
  getSessionFromCtx,
  sessionMiddleware,
} from "better-auth/api";
import * as v from "valibot";
import type { ServerEnv } from "@/shared/config/env";

const ENROLLMENT_MINUTES = 5;
const ENROLLMENT_PATHS = ["/passkey/generate-register-options", "/passkey/verify-registration"];
const NAMED_PATHS = ["/passkey/verify-registration", "/passkey/update-passkey"];
export const MAX_PASSKEYS = 10;
export const PASSKEY_NAME_MAX = 64;
export const PASSKEY_ENROLLMENT_REFUSED = "PASSKEY_ENROLLMENT_NOT_ALLOWED";
export const PASSKEY_LIMIT_REACHED = "PASSKEY_LIMIT_REACHED";

const enrollmentIdentifier = (sessionId: string) => `passkey-enrollment:${sessionId}`;

const EnrollmentSchema = v.object({ password: v.pipe(v.string(), v.maxLength(1024)) });

export type PasskeyHooks = {
  /** After a passkey is added: the person is told, in case it wasn't them. */
  passkeyAdded?: (user: { email: string; locale?: unknown }, name: string | undefined) => void;
};

/**
 * Passkeys, when PASSKEYS is on: discoverable credentials with user verification, so one is two
 * factors and sign-in asks for no email first. Only this server's own origin may use them.
 */
export function passkeyPlugins(env: ServerEnv, hooks: PasskeyHooks = {}) {
  if (!env.passkeys) return [];
  return [
    passkey({
      rpID: env.passkeys.rpId,
      rpName: env.appName,
      origin: env.betterAuthUrl,
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
    }),
    passkeyEnrollmentGate(hooks, env.passkeys.rpId),
  ];
}

/**
 * A session alone can't add a passkey, or a stolen cookie would leave its thief a lasting way in.
 * The password grants this session a few minutes to add one passkey (`/passkey/allow-enrollment`,
 * rate limited like a password change); the plugin's endpoints refuse anything else.
 */
function passkeyEnrollmentGate(hooks: PasskeyHooks, rpId: string) {
  return {
    id: "passkey-enrollment-gate",
    schema: { passkey: { fields: { rpId: { type: "string", required: false, input: false } } } },
    endpoints: {
      allowPasskeyEnrollment: createAuthEndpoint(
        "/passkey/allow-enrollment",
        { method: "POST", body: EnrollmentSchema, use: [sessionMiddleware] },
        async (ctx) => {
          const { session, user } = ctx.context.session;
          const account = await ctx.context.internalAdapter.findCredentialAccount(user.id);
          const right =
            typeof account?.password === "string" &&
            (await ctx.context.password.verify({
              hash: account.password,
              password: ctx.body.password,
            }));
          if (!right) {
            throw new APIError("BAD_REQUEST", {
              code: "INVALID_PASSWORD",
              message: "Invalid password",
            });
          }
          const added = await ctx.context.adapter.count({
            model: "passkey",
            where: [{ field: "userId", value: user.id }],
          });
          if (added >= MAX_PASSKEYS) {
            throw new APIError("BAD_REQUEST", {
              code: PASSKEY_LIMIT_REACHED,
              message: `An account can have ${MAX_PASSKEYS} passkeys.`,
            });
          }
          const identifier = enrollmentIdentifier(session.id);
          await ctx.context.internalAdapter.deleteVerificationByIdentifier(identifier);
          await ctx.context.internalAdapter.createVerificationValue({
            identifier,
            value: user.id,
            expiresAt: new Date(Date.now() + ENROLLMENT_MINUTES * 60_000),
          });
          return ctx.json({ expiresInMinutes: ENROLLMENT_MINUTES });
        },
      ),
    },
    hooks: {
      before: [
        {
          matcher: (ctx) => NAMED_PATHS.includes(ctx.path ?? ""),
          handler: createAuthMiddleware(async (ctx) => {
            const name: unknown = ctx.body?.name;
            if (typeof name === "string" && name.trim().length > PASSKEY_NAME_MAX) {
              throw new APIError("BAD_REQUEST", {
                code: "PASSKEY_NAME_TOO_LONG",
                message: `A passkey's name is at most ${PASSKEY_NAME_MAX} characters.`,
              });
            }
          }),
        },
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
            const name: unknown = ctx.body?.name;
            hooks.passkeyAdded?.(
              session.user,
              typeof name === "string" && name.trim() ? name.trim() : undefined,
            );
            const created = ctx.context.returned as { id?: unknown } | undefined;
            if (typeof created?.id !== "string") return;
            await ctx.context.adapter
              .update({
                model: "passkey",
                where: [
                  { field: "id", value: created.id },
                  { field: "userId", value: session.user.id },
                ],
                update: { rpId },
              })
              .catch((error: unknown) =>
                ctx.context.logger.error("Recording a passkey's rp ID failed", error),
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
  "/passkey/allow-enrollment": { window: 5 * 60, max: 5 },
};

/**
 * At start: passkeys made for another domain can't sign anyone in, as the browser offers a
 * passkey only to the domain it was made for. Says how many, and how to keep them working.
 */
export async function warnAboutPasskeysElsewhere(database: Executor, rpId: string): Promise<void> {
  for (const other of await passkeysForOtherRpIds(database, rpId)) {
    console.warn(
      `auth: ${other.passkeys} passkey(s) were made for ${other.rpId}, not ${rpId}: they can't sign anyone in. Set PASSKEY_RP_ID=${other.rpId} to keep them working, or tell their owners to add new ones.`,
    );
  }
}
