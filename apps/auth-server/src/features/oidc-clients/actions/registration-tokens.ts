"use server";

import { db } from "@repo/db";
import { refresh } from "next/cache";
import * as v from "valibot";
import { CAPTCHA_MESSAGE } from "@/shared/auth/auth-errors";
import { requireAdmin } from "@/shared/auth/session";
import { env } from "@/shared/config/env";
import { formPassesTurnstile } from "@/shared/security/turnstile-form";
import { traceFlow } from "@/shared/telemetry/trace-flow";
import { parseForm } from "@/shared/validation/field-errors";
import {
  CreateRegistrationTokenSchema,
  RegistrationTokenIdSchema,
} from "../schemas/registration-token";
import { CLIENTS_PATH } from "../server/clients";
import { createRegistrationToken, revokeRegistrationToken } from "../server/registration-tokens";
import type { CreateRegistrationTokenState, CreateRegistrationTokenValues } from "../types";

// The admin's registration token actions: the admin session, valibot, then the database.
// Public POST endpoints like any server action.

export async function createRegistrationTokenAction(
  previous: CreateRegistrationTokenState,
  formData: FormData,
): Promise<CreateRegistrationTokenState> {
  await requireAdmin(CLIENTS_PATH);
  const text = (name: string) => {
    const value = formData.get(name);
    return typeof value === "string" ? value : "";
  };
  const values: CreateRegistrationTokenValues = {
    name: text("name"),
    lifetime: text("lifetime"),
    maxRegistrations: text("maxRegistrations"),
  };
  const attempt = previous.status === "editing" ? previous.attempt + 1 : 0;

  // A token nothing would accept: the setting changed while the page was open.
  if (env().oauth.clientRegistration !== "token") {
    return {
      status: "editing",
      values,
      attempt,
      formError: "Registration with a token is off on this server (CLIENT_REGISTRATION).",
    };
  }
  const parsed = parseForm(CreateRegistrationTokenSchema, values);
  if (!parsed.ok) return { status: "editing", values, errors: parsed.errors, attempt };
  if (!(await formPassesTurnstile(formData))) {
    return { status: "editing", values, attempt, formError: CAPTCHA_MESSAGE };
  }

  const { value: created } = await traceFlow("admin.registration_token.create", async () => ({
    ok: true as const,
    value: await createRegistrationToken(db, parsed.value),
  }));
  refresh();
  return { status: "created", ...created };
}

export async function revokeRegistrationTokenAction(id: unknown): Promise<{ ok: boolean }> {
  await requireAdmin(CLIENTS_PATH);
  const parsed = v.safeParse(RegistrationTokenIdSchema, id);
  if (!parsed.success) return { ok: false };
  const ok = await traceFlow("admin.registration_token.revoke", () =>
    revokeRegistrationToken(db, parsed.output),
  );
  refresh();
  return { ok };
}
