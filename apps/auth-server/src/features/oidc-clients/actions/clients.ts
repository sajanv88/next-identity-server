"use server";

import { db, getOAuthClient } from "@repo/db";
import { refresh } from "next/cache";
import { headers } from "next/headers";
import * as v from "valibot";
import { getAuth, getWebhookEvents } from "@/shared/auth/auth";
import { CAPTCHA_MESSAGE } from "@/shared/auth/auth-errors";
import { requireAdmin } from "@/shared/auth/session";
import { env } from "@/shared/config/env";
import { formPassesTurnstile } from "@/shared/security/turnstile-form";
import { traceFlow } from "@/shared/telemetry/trace-flow";
import { ClientIdSchema, parseCreateClient, parseUpdateClient } from "../schemas/client";
import { apiAccessProblems } from "../server/api-access";
import {
  CLIENTS_PATH,
  createClient,
  deleteClient,
  kindOf,
  rotateClientSecret,
  setSelfRegisteredClientDisabledByAdmin,
  updateClient,
} from "../server/clients";
import type {
  ClientCredentials,
  ClientProblem,
  ClientResult,
  CreateClientState,
  CreateClientValues,
  UpdateClientState,
  UpdateClientValues,
} from "../types";

// The admin's client actions. Each one: the admin session (Next has already checked the
// request's Origin against the host), then valibot, then the plugin, which checks the session
// and the admin role again. They're public POST endpoints like any server action.

/** A text field of the form, or "" when it's missing. */
function text(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === "string" ? value : "";
}

/** Every checked box of a group of checkboxes. */
function picked(formData: FormData, name: string): string[] {
  return formData.getAll(name).filter((value): value is string => typeof value === "string");
}

function valuesFrom(formData: FormData): CreateClientValues {
  return {
    name: text(formData, "name"),
    kind: text(formData, "kind"),
    redirectUris: text(formData, "redirectUris"),
    apis: picked(formData, "apis"),
    scopes: picked(formData, "scopes"),
  };
}

/** What a redirect URI may be, where this server runs. */
function redirectUriAdvice(): string {
  return env().isProduction
    ? "Use https:// addresses, with no #fragment."
    : "Use https:// addresses, with no #fragment. While developing, http:// works on localhost, 127.0.0.1 and *.localtest.me.";
}

/** Why a client wasn't created, in words an admin can act on. */
const CREATE_PROBLEMS: Record<Exclude<ClientProblem, "invalid-redirect-uri">, string> = {
  "not-allowed":
    "Only an admin can create clients, and this session isn't one any more. Sign in again.",
  "not-found": "The client wasn't created. Reload the page and try again.",
  "not-confidential": "The client wasn't created. Reload the page and try again.",
  provisioned: "The client wasn't created. Reload the page and try again.",
  failed: "The server couldn't create the client. The reason is in its log.",
};

export async function createClientAction(
  previous: CreateClientState,
  formData: FormData,
): Promise<CreateClientState> {
  await requireAdmin(CLIENTS_PATH);
  const values = valuesFrom(formData);
  const attempt = previous.status === "editing" ? previous.attempt + 1 : 0;

  const parsed = parseCreateClient(values);
  if (!parsed.ok) return { status: "editing", values, errors: parsed.errors, attempt };
  const access = apiAccessProblems(parsed.value.kind, parsed.value, env().oauth);
  if (Object.keys(access).length > 0) return { status: "editing", values, errors: access, attempt };

  if (!(await formPassesTurnstile(formData))) {
    return { status: "editing", values, attempt, formError: CAPTCHA_MESSAGE };
  }

  const result = await traceFlow(
    "admin.client.create",
    async () => createClient(getAuth(), await headers(), parsed.value),
    { "oauth.client.type": parsed.value.kind },
  );
  if (!result.ok) {
    return result.problem === "invalid-redirect-uri"
      ? {
          status: "editing",
          values,
          attempt,
          errors: { redirectUris: redirectUriAdvice() },
        }
      : { status: "editing", values, attempt, formError: CREATE_PROBLEMS[result.problem] };
  }

  refresh();
  return { status: "created", credentials: result.value };
}

export async function updateClientAction(
  previous: UpdateClientState,
  formData: FormData,
): Promise<UpdateClientState> {
  await requireAdmin(CLIENTS_PATH);
  const values: UpdateClientValues = {
    name: text(formData, "name"),
    redirectUris: text(formData, "redirectUris"),
    apis: picked(formData, "apis"),
    scopes: picked(formData, "scopes"),
  };
  const attempt = previous.attempt + 1;
  const failed = (formError: string): UpdateClientState => ({
    status: "editing",
    values,
    attempt,
    formError,
  });

  // The client as it's stored: its kind decides the fields, and whether it may be changed here.
  const clientId = v.safeParse(ClientIdSchema, text(formData, "clientId"));
  const existing = clientId.success ? await getOAuthClient(db, clientId.output) : undefined;
  if (!existing) return failed(UPDATE_PROBLEMS["not-found"]);
  const kind = kindOf(existing);

  const parsed = parseUpdateClient(kind, { ...values, clientId: existing.clientId });
  if (!parsed.ok) {
    const { clientId: _, ...errors } = parsed.errors;
    return { status: "editing", values, attempt, errors };
  }
  const access = apiAccessProblems(kind, parsed.value, env().oauth);
  if (Object.keys(access).length > 0) return { status: "editing", values, attempt, errors: access };
  if (!(await formPassesTurnstile(formData))) return failed(CAPTCHA_MESSAGE);

  const result = await traceFlow(
    "admin.client.update",
    async () => updateClient(getAuth(), await headers(), parsed.value, existing),
    { "oauth.client.id": existing.clientId },
  );
  if (!result.ok) {
    return result.problem === "invalid-redirect-uri"
      ? { status: "editing", values, attempt, errors: { redirectUris: redirectUriAdvice() } }
      : failed(UPDATE_PROBLEMS[result.problem]);
  }

  refresh();
  return { status: "saved", name: parsed.value.name, attempt };
}

const UPDATE_FAILED =
  "The server couldn't save all the changes. Save again to finish them; the reason is in its log.";

const UPDATE_PROBLEMS: Record<Exclude<ClientProblem, "invalid-redirect-uri">, string> = {
  "not-found": "That client no longer exists. Reload the page.",
  "not-allowed":
    "This client can't be changed here: your admin session may have ended (sign in again), or it wasn't made here.",
  "not-confidential": UPDATE_FAILED,
  provisioned:
    "This client is managed by the provisioning file. Change it there, then run pnpm clients:provision.",
  failed: UPDATE_FAILED,
};

const NOT_FOUND = { ok: false, problem: "not-found" } as const satisfies ClientResult<never>;

export async function rotateClientSecretAction(
  clientId: unknown,
): Promise<ClientResult<ClientCredentials>> {
  await requireAdmin(CLIENTS_PATH);
  const parsed = v.safeParse(ClientIdSchema, clientId);
  if (!parsed.success) return NOT_FOUND;
  return traceFlow(
    "admin.client.rotate_secret",
    async () => rotateClientSecret(getAuth(), await headers(), parsed.output),
    { "oauth.client.id": parsed.output },
  );
}

export async function deleteClientAction(
  clientId: unknown,
): Promise<{ ok: true } | { ok: false; problem: ClientProblem }> {
  await requireAdmin(CLIENTS_PATH);
  const parsed = v.safeParse(ClientIdSchema, clientId);
  if (!parsed.success) return NOT_FOUND;
  const result = await traceFlow(
    "admin.client.delete",
    async () => deleteClient(getAuth(), await headers(), parsed.output),
    { "oauth.client.id": parsed.output },
  );
  if (result.ok || result.problem === "not-found") refresh();
  return result.ok ? { ok: true } : result;
}

export async function setClientDisabledAction(
  clientId: unknown,
  disabled: unknown,
): Promise<ClientResult<{ disabled: boolean }>> {
  const session = await requireAdmin(CLIENTS_PATH);
  const parsed = v.safeParse(v.object({ clientId: ClientIdSchema, disabled: v.boolean() }), {
    clientId,
    disabled,
  });
  if (!parsed.success) return NOT_FOUND;
  const { clientId: id, disabled: off } = parsed.output;
  const result = await traceFlow(
    off ? "admin.client.disable" : "admin.client.enable",
    () =>
      setSelfRegisteredClientDisabledByAdmin(
        { database: db, webhooks: getWebhookEvents(), actorUserId: session.user.id },
        id,
        off,
      ),
    { "oauth.client.id": id },
  );
  refresh();
  return result;
}
