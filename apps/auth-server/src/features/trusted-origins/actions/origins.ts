"use server";

import { db } from "@repo/db";
import { refresh } from "next/cache";
import * as v from "valibot";
import { getAddedOrigins, getWebhookEvents } from "@/shared/auth/auth";
import { CAPTCHA_MESSAGE } from "@/shared/auth/auth-errors";
import { requireAdmin } from "@/shared/auth/session";
import { MAX_ADDED_ORIGINS } from "@/shared/auth/trusted-origins";
import { env } from "@/shared/config/env";
import { formPassesTurnstile } from "@/shared/security/turnstile-form";
import { traceFlow } from "@/shared/telemetry/trace-flow";
import { parseForm } from "@/shared/validation/field-errors";
import { AddOriginSchema, OriginIdSchema } from "../schemas/origin";
import { addOrigin, removeOrigin, TRUSTED_ORIGINS_PATH } from "../server/origins";
import type { AddOriginProblem, AddOriginState, AddOriginValues } from "../types";

// The trusted origins screen's actions: the admin session, valibot, then the database. Public
// POST endpoints like any server action.

/** What the form says about each problem: under the origin, or above the form for the limit. */
const PROBLEM_TEXT: Record<AddOriginProblem, string> = {
  "own-origin": "That's this server's own origin, which is always trusted.",
  deployment: "It's trusted already: it's in the deployment's TRUSTED_ORIGINS.",
  duplicate: "It's in the list already.",
  insecure: "Use https: this server runs in production, where an http origin isn't trusted.",
  limit: `There are ${MAX_ADDED_ORIGINS} added origins, the most there can be. Remove one first.`,
};

export async function addTrustedOriginAction(
  previous: AddOriginState,
  formData: FormData,
): Promise<AddOriginState> {
  const session = await requireAdmin(TRUSTED_ORIGINS_PATH);
  const text = (name: string) => {
    const value = formData.get(name);
    return typeof value === "string" ? value : "";
  };
  const values: AddOriginValues = { origin: text("origin"), label: text("label") };
  const attempt = previous.attempt + 1;

  const parsed = parseForm(AddOriginSchema, values);
  if (!parsed.ok) return { status: "editing", values, errors: parsed.errors, attempt };
  if (!(await formPassesTurnstile(formData))) {
    return { status: "editing", values, attempt, formError: CAPTCHA_MESSAGE };
  }

  const result = await traceFlow("admin.trusted_origin.add", () =>
    addOrigin(
      { db, env: env(), addedOrigins: getAddedOrigins(), webhooks: getWebhookEvents() },
      session.user.id,
      parsed.value,
    ),
  );
  if (result.kind === "problem") {
    const message = PROBLEM_TEXT[result.problem];
    return result.problem === "limit"
      ? { status: "editing", values, attempt, formError: message }
      : { status: "editing", values, attempt, errors: { origin: message } };
  }
  refresh();
  return { status: "added", origin: result.origin, attempt };
}

export async function removeTrustedOriginAction(id: unknown): Promise<{ ok: boolean }> {
  const session = await requireAdmin(TRUSTED_ORIGINS_PATH);
  const parsed = v.safeParse(OriginIdSchema, id);
  if (!parsed.success) return { ok: false };
  const result = await traceFlow("admin.trusted_origin.remove", () =>
    removeOrigin(
      { db, addedOrigins: getAddedOrigins(), webhooks: getWebhookEvents() },
      session.user.id,
      parsed.output,
    ),
  );
  refresh();
  return { ok: result.kind === "removed" };
}
