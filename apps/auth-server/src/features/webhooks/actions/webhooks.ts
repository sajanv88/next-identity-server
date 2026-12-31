"use server";

import { db } from "@repo/db";
import { refresh } from "next/cache";
import * as v from "valibot";
import { getAuth, getWebhookSender, getWebhookSettings } from "@/shared/auth/auth";
import { CAPTCHA_MESSAGE } from "@/shared/auth/auth-errors";
import { requireAdmin } from "@/shared/auth/session";
import { env } from "@/shared/config/env";
import { formPassesTurnstile } from "@/shared/security/turnstile-form";
import { traceFlow } from "@/shared/telemetry/trace-flow";
import { parseForm } from "@/shared/validation/field-errors";
import { webhookTransport } from "@/shared/webhooks/transport";
import type { VerificationResult } from "@/shared/webhooks/verification";
import { WEBHOOKS_PATH, webhookPath } from "../paths";
import {
  AddWebhookSchema,
  EditWebhookSchema,
  SwitchSchema,
  WebhookIdSchema,
} from "../schemas/webhook";
import {
  type AddWebhookProblem,
  addWebhook,
  editWebhook,
  removeWebhook,
  resendDelivery,
  sendTestEvent,
  setWebhookEnabled,
  setWebhooksOn,
  type WebhookAdminDeps,
} from "../server/webhooks";
import type { ActionAnswer, AddWebhookState, AddWebhookValues, EditWebhookState } from "../types";

// The webhooks screen's actions: the admin session, valibot, then a function in server/ that
// finds the webhook again. Public POST endpoints like any server action.

function deps(): WebhookAdminDeps {
  const settings = env();
  return {
    database: db,
    env: settings,
    sign: async (event) => (await getAuth().api.signSecurityEvent({ body: event })).token,
    send: webhookTransport(settings),
    settings: getWebhookSettings(),
    sender: getWebhookSender(),
  };
}

const NOT_FOUND = "That webhook no longer exists. Reload the page.";

/** What the receiver's answer to a verification event means, for the admin. */
function answerText(result: Extract<VerificationResult, { ok: false }>): string {
  switch (result.problem) {
    case "refused":
      return `The URL answered ${result.status} to the verification event. It must answer with a 2xx status.`;
    case "timeout":
      return "The URL didn't answer the verification event within 10 seconds.";
    case "private-address":
      return "The URL points to a private address, where events aren't sent.";
    default:
      return "Nothing answered at the URL.";
  }
}

const ORGANIZATION_GONE = "An organization you chose no longer exists. Reload the page.";

function problemText(problem: AddWebhookProblem): string {
  if (problem === "service") return "That service can't take webhooks. Reload the page.";
  if (problem === "organization") return ORGANIZATION_GONE;
  if (problem === "duplicate") return "This service already has a webhook at that URL.";
  return env().isProduction
    ? "Use https on a public address."
    : "Use https on a public address, or http on this machine or *.localtest.me.";
}

const text = (form: FormData, name: string) => {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
};

const listOf = (form: FormData, name: string) =>
  form.getAll(name).filter((value): value is string => typeof value === "string");

const eventsOf = (form: FormData) => listOf(form, "events");

/** "Only accounts at chosen organizations" unchecked sends no organizations: every account. */
const organizationsOf = (form: FormData) =>
  form.get("scoped") === "on" ? listOf(form, "organizationIds") : [];

/** Limited to organizations with none chosen: refused, never taken as every account. */
const NO_ORGANIZATION =
  "Choose at least one organization, or untick Only accounts at chosen organizations.";
const scopedToNone = (form: FormData) =>
  form.get("scoped") === "on" && listOf(form, "organizationIds").length === 0;

export async function setWebhooksOnAction(enabled: unknown): Promise<ActionAnswer> {
  const session = await requireAdmin(WEBHOOKS_PATH);
  const parsed = v.safeParse(SwitchSchema, enabled);
  if (!parsed.success) return { ok: false, message: "That didn't work. Reload the page." };
  await traceFlow(parsed.output ? "admin.webhooks.on" : "admin.webhooks.off", () =>
    setWebhooksOn(deps(), session.user.id, parsed.output),
  );
  refresh();
  return { ok: true };
}

export async function addWebhookAction(
  previous: AddWebhookState,
  formData: FormData,
): Promise<AddWebhookState> {
  const session = await requireAdmin(WEBHOOKS_PATH);
  const values: AddWebhookValues = {
    clientId: text(formData, "clientId"),
    url: text(formData, "url"),
    events: eventsOf(formData),
    includePersonalData: formData.get("includePersonalData") === "on",
    organizationIds: organizationsOf(formData),
  };
  const attempt = previous.attempt + 1;

  const parsed = parseForm(AddWebhookSchema, values);
  if (!parsed.ok) return { status: "editing", values, errors: parsed.errors, attempt };
  if (scopedToNone(formData)) {
    return { status: "editing", values, attempt, formError: NO_ORGANIZATION };
  }
  if (!(await formPassesTurnstile(formData))) {
    return { status: "editing", values, attempt, formError: CAPTCHA_MESSAGE };
  }

  const result = await traceFlow("admin.webhook.create", () =>
    addWebhook(deps(), session.user.id, parsed.value),
  );
  if (result.kind === "problem") {
    const message = problemText(result.problem);
    if (result.problem === "organization") {
      return { status: "editing", values, attempt, formError: message };
    }
    const field = result.problem === "service" ? "clientId" : "url";
    return { status: "editing", values, attempt, errors: { [field]: message } };
  }
  if (result.kind === "unverified") {
    return {
      status: "editing",
      values,
      attempt,
      formError: `${answerText(result.verification)} The webhook wasn't saved.`,
    };
  }
  // No refresh: the dialog goes on to the new webhook's page. Refreshing here would swap the
  // empty list for the table and unmount the open dialog before it could.
  return { status: "added", id: result.id, attempt };
}

export async function editWebhookAction(
  id: string,
  previous: EditWebhookState,
  formData: FormData,
): Promise<EditWebhookState> {
  await requireAdmin(WEBHOOKS_PATH);
  const values = {
    events: eventsOf(formData),
    includePersonalData: formData.get("includePersonalData") === "on",
    organizationIds: organizationsOf(formData),
  };
  const attempt = previous.attempt + 1;
  const webhookId = v.safeParse(WebhookIdSchema, id);
  if (!webhookId.success) return { status: "editing", values, attempt, formError: NOT_FOUND };
  const parsed = parseForm(EditWebhookSchema, values);
  if (!parsed.ok) return { status: "editing", values, errors: parsed.errors, attempt };
  if (scopedToNone(formData)) {
    return { status: "editing", values, attempt, formError: NO_ORGANIZATION };
  }

  const result = await traceFlow("admin.webhook.update", () =>
    editWebhook(deps(), webhookId.output, parsed.value),
  );
  if (result.kind === "not-found") {
    return { status: "editing", values, attempt, formError: NOT_FOUND };
  }
  if (result.kind === "organization") {
    return { status: "editing", values, attempt, formError: ORGANIZATION_GONE };
  }
  refresh();
  return { status: "saved", attempt };
}

export async function setWebhookEnabledAction(
  id: unknown,
  enabled: unknown,
): Promise<ActionAnswer> {
  await requireAdmin(WEBHOOKS_PATH);
  const webhookId = v.safeParse(WebhookIdSchema, id);
  const on = v.safeParse(SwitchSchema, enabled);
  if (!webhookId.success || !on.success) return { ok: false, message: NOT_FOUND };
  const result = await traceFlow(on.output ? "admin.webhook.enable" : "admin.webhook.disable", () =>
    setWebhookEnabled(deps(), webhookId.output, on.output),
  );
  refresh();
  return result.kind === "not-found" ? { ok: false, message: NOT_FOUND } : { ok: true };
}

export async function deleteWebhookAction(id: unknown): Promise<ActionAnswer> {
  await requireAdmin(WEBHOOKS_PATH);
  const webhookId = v.safeParse(WebhookIdSchema, id);
  if (!webhookId.success) return { ok: false, message: NOT_FOUND };
  const result = await traceFlow("admin.webhook.delete", () =>
    removeWebhook(deps(), webhookId.output),
  );
  return result.kind === "not-found" ? { ok: false, message: NOT_FOUND } : { ok: true };
}

export async function sendTestEventAction(id: unknown): Promise<ActionAnswer> {
  await requireAdmin(WEBHOOKS_PATH);
  const webhookId = v.safeParse(WebhookIdSchema, id);
  if (!webhookId.success) return { ok: false, message: NOT_FOUND };
  const result = await traceFlow("admin.webhook.test", () =>
    sendTestEvent(deps(), webhookId.output),
  );
  if (result.kind === "not-found") return { ok: false, message: NOT_FOUND };
  if (result.kind === "service-disabled") {
    return { ok: false, message: "Its service is disabled. Enable it on OIDC clients first." };
  }
  return result.ok
    ? { ok: true, message: `The URL answered ${result.status} to a verification event.` }
    : { ok: false, message: answerText(result) };
}

export async function resendDeliveryAction(
  webhookId: unknown,
  deliveryId: unknown,
): Promise<ActionAnswer> {
  const parsedWebhook = v.safeParse(WebhookIdSchema, webhookId);
  await requireAdmin(parsedWebhook.success ? webhookPath(parsedWebhook.output) : WEBHOOKS_PATH);
  const parsedDelivery = v.safeParse(WebhookIdSchema, deliveryId);
  if (!parsedWebhook.success || !parsedDelivery.success) {
    return { ok: false, message: "That delivery no longer exists. Reload the page." };
  }
  const result = await traceFlow("admin.webhook.resend", () =>
    resendDelivery(deps(), parsedWebhook.output, parsedDelivery.output),
  );
  refresh();
  return result.kind === "queued"
    ? { ok: true, message: "It's sent again within a few seconds." }
    : { ok: false, message: "That delivery is being sent now, or no longer exists." };
}
