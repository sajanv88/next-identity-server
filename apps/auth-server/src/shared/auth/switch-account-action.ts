"use server";

import type { Route } from "next";
import { redirect } from "next/navigation";
import * as v from "valibot";
import { traceFlow } from "@/shared/telemetry/trace-flow";
import { SECURITY_PAGES } from "./account-pages";
import { switchAccount } from "./account-switching";
import { LOGIN_PATH } from "./constants";
import { safeReturnPath } from "./return-path";
import { callAuth } from "./server-endpoint";
import { getSession } from "./session";

const SwitchSchema = v.object({
  sessionId: v.pipe(v.string(), v.uuid()),
  returnTo: v.string(),
});

/**
 * The top bar's "Switch to": makes another account this browser remembers the active one, then
 * the same page as that person (My profile instead of an admin page, which they may not see).
 * The session is found again among this browser's own; Next has checked the Origin.
 */
export async function switchAccountAction(sessionId: string, returnTo: string): Promise<void> {
  if (!(await getSession())) redirect(LOGIN_PATH as Route);
  const input = v.safeParse(SwitchSchema, { sessionId, returnTo });
  if (!input.success) return;
  await traceFlow("auth.account.switch", () => switchAccount(callAuth, input.output.sessionId));
  const page = safeReturnPath(input.output.returnTo);
  redirect((page.startsWith("/admin") ? SECURITY_PAGES.password : page) as Route);
}
