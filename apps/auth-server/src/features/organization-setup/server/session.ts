import "server-only";
import { db, endSetupSession } from "@repo/db";
import { cookies } from "next/headers";
import { connection } from "next/server";
import { endOrganizationPolicySessions, getAuth, getPlatformClient } from "@/shared/auth/auth";
import { hashSetupSecret, SETUP_COOKIE, SETUP_PAGE } from "@/shared/auth/setup-links";
import { env } from "@/shared/config/env";
import { type SetupDeps, type SetupTarget, sessionTarget } from "./setup";

/** The app's dependencies for the setup page's work. */
export function setupDeps(): SetupDeps {
  return {
    db,
    env: env(),
    endPolicySessions: endOrganizationPolicySessions,
    directory: env().scim ? getAuth().api : undefined,
  };
}

/**
 * The platform's client while the organization API is on: only its links work. After
 * connection(), since the cache reads the clock, which Cache Components allows only at request time.
 */
export async function currentPlatform(): Promise<string | null> {
  await connection();
  return env().oauth.organizationApi ? getPlatformClient().get() : null;
}

/** This browser's setup session: the organization it's for, while it lasts. */
export async function currentSetup(): Promise<SetupTarget | undefined> {
  const secret = (await cookies()).get(SETUP_COOKIE)?.value;
  return secret ? sessionTarget(db, secret, await currentPlatform()) : undefined;
}

/** Keeps the setup session in this browser, on the setup page's paths only. */
export async function keepSetupSession(secret: string, expiresAt: Date): Promise<void> {
  (await cookies()).set(SETUP_COOKIE, secret, {
    httpOnly: true,
    secure: env().betterAuthUrl.startsWith("https://"),
    sameSite: "lax",
    path: SETUP_PAGE,
    expires: expiresAt,
  });
}

/** Ends this browser's setup session, here and in the table. */
export async function endThisSetupSession(): Promise<void> {
  const store = await cookies();
  const secret = store.get(SETUP_COOKIE)?.value;
  if (secret) await endSetupSession(db, hashSetupSecret(secret));
  store.delete({ name: SETUP_COOKIE, path: SETUP_PAGE });
}
