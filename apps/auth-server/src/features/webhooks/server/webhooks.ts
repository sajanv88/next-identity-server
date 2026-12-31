import "server-only";
import {
  countWebhookDeliveries,
  createWebhook,
  deleteWebhook,
  type Executor,
  getWebhook,
  getWebhookSettings,
  listAdminServiceClients,
  listWebhookDeliveries,
  listWebhooks,
  organizationChoices,
  resendWebhookDelivery,
  saveWebhookSettings,
  updateWebhook,
  type WebhookDeliveryRow,
  type WebhookSummary,
  webhookExists,
} from "@repo/db";
import type { CachedRead } from "@/shared/config/cached-read";
import type { ServerEnv } from "@/shared/config/env-schema";
import { type PageWindow, pageOffset, pageWindow } from "@/shared/validation/paging";
import type { SecurityEvent } from "@/shared/webhooks/signing";
import { type SendSecurityEvent, webhookUrlAllowed } from "@/shared/webhooks/transport";
import { sendVerificationEvent, type VerificationResult } from "@/shared/webhooks/verification";
import type { AddWebhookInput, EditWebhookInput } from "../schemas/webhook";
import type {
  DeliveryRow,
  DeliveryStatus,
  OrganizationChoice,
  ServiceChoice,
  WebhookRow,
} from "../types";

export const DELIVERIES_PER_PAGE = 50;

/** What the webhooks screen's server functions need; tests pass a stubbed `send`. */
export type WebhookAdminDeps = {
  database: Executor;
  env: Pick<ServerEnv, "isProduction">;
  sign: (event: SecurityEvent) => Promise<string>;
  send: SendSecurityEvent;
  /** Cleared after the switch changes, so this replica follows at once. */
  settings: CachedRead<boolean>;
  /** Asked for a round once something may be due. */
  sender: { kick(): void };
};

export function toWebhookRow(webhook: WebhookSummary): WebhookRow {
  return {
    id: webhook.id,
    clientId: webhook.clientId,
    service: webhook.clientName || webhook.clientId,
    serviceDisabled: webhook.clientDisabled,
    url: webhook.url,
    events: webhook.events,
    includePersonalData: webhook.includePersonalData,
    organizationIds: webhook.organizationIds,
    enabled: webhook.enabled,
    createdAt: webhook.createdAt.toISOString(),
    lastDeliveredAt: webhook.lastDeliveredAt?.toISOString() ?? null,
    failing: webhook.failing,
  };
}

function statusOf(delivery: WebhookDeliveryRow): DeliveryStatus {
  if (delivery.status !== "pending") return delivery.status;
  return delivery.attempts > 0 ? "retrying" : "pending";
}

function toDeliveryRow(delivery: WebhookDeliveryRow): DeliveryRow {
  return {
    id: delivery.id,
    eventType: delivery.eventType,
    status: statusOf(delivery),
    attempts: delivery.attempts,
    lastStatus: delivery.lastStatus,
    lastProblem: delivery.lastProblem,
    createdAt: delivery.createdAt.toISOString(),
    nextAttemptAt: delivery.nextAttemptAt?.toISOString() ?? null,
  };
}

/** The services a webhook can be for: the admins' own, and on. */
export async function serviceChoices(database: Executor): Promise<ServiceChoice[]> {
  return (await listAdminServiceClients(database))
    .filter((client) => !client.disabled)
    .map((client) => ({ clientId: client.clientId, name: client.name || client.clientId }));
}

export type WebhooksScreenData = {
  enabled: boolean;
  webhooks: WebhookRow[];
  services: ServiceChoice[];
  organizations: OrganizationChoice[];
};

export async function webhooksScreenData(database: Executor): Promise<WebhooksScreenData> {
  const [settings, webhooks, services, organizations] = await Promise.all([
    getWebhookSettings(database),
    listWebhooks(database),
    serviceChoices(database),
    organizationChoices(database),
  ]);
  return {
    enabled: settings.enabled,
    webhooks: webhooks.map(toWebhookRow),
    services,
    organizations,
  };
}

/** Whether every organization chosen exists (a deleted one's id may still be on a webhook). */
async function organizationsExist(database: Executor, ids: readonly string[]): Promise<boolean> {
  if (ids.length === 0) return true;
  const known = new Set(
    (await organizationChoices(database)).map((organization) => organization.id),
  );
  return ids.every((id) => known.has(id));
}

export type WebhookPageData = PageWindow & {
  webhook: WebhookRow;
  deliveries: DeliveryRow[];
  /** Whether webhooks are on at all. */
  sending: boolean;
  organizations: OrganizationChoice[];
};

/** Undefined for an id that isn't a webhook's. */
export async function webhookPageData(
  database: Executor,
  id: string,
  page: number,
): Promise<WebhookPageData | undefined> {
  const webhook = await getWebhook(database, id);
  if (!webhook) return undefined;
  const [total, settings, organizations] = await Promise.all([
    countWebhookDeliveries(database, id),
    getWebhookSettings(database),
    organizationChoices(database),
  ]);
  const window = pageWindow(page, total, DELIVERIES_PER_PAGE);
  const deliveries = await listWebhookDeliveries(database, id, {
    limit: DELIVERIES_PER_PAGE,
    offset: pageOffset(window),
  });
  return {
    ...window,
    webhook: toWebhookRow(webhook),
    deliveries: deliveries.map(toDeliveryRow),
    sending: settings.enabled,
    organizations,
  };
}

/** Turns every webhook on or off. While off, no event is written. */
export async function setWebhooksOn(
  deps: WebhookAdminDeps,
  actorUserId: string,
  enabled: boolean,
): Promise<{ kind: "on" | "off" }> {
  await saveWebhookSettings(deps.database, { enabled, updatedBy: actorUserId });
  deps.settings.clear();
  if (enabled) deps.sender.kick();
  return { kind: enabled ? "on" : "off" };
}

export type AddWebhookProblem = "service" | "url" | "duplicate" | "organization";

export type AddWebhookResult =
  | { kind: "added"; id: string }
  | { kind: "problem"; problem: AddWebhookProblem }
  | { kind: "unverified"; verification: Extract<VerificationResult, { ok: false }> };

/**
 * Sends Shared Signals' verification event first, and keeps the webhook only if the receiver
 * answered it with a 2xx: an address that doesn't take events is never saved.
 */
export async function addWebhook(
  deps: WebhookAdminDeps,
  actorUserId: string,
  input: AddWebhookInput,
): Promise<AddWebhookResult> {
  const services = await serviceChoices(deps.database);
  if (!services.some((service) => service.clientId === input.clientId)) {
    return { kind: "problem", problem: "service" };
  }
  if (!webhookUrlAllowed(input.url, deps.env)) return { kind: "problem", problem: "url" };
  if (!(await organizationsExist(deps.database, input.organizationIds))) {
    return { kind: "problem", problem: "organization" };
  }
  if (await webhookExists(deps.database, input.clientId, input.url)) {
    return { kind: "problem", problem: "duplicate" };
  }
  const verification = await sendVerificationEvent(deps, input);
  if (!verification.ok) return { kind: "unverified", verification };
  const id = await createWebhook(deps.database, { ...input, createdBy: actorUserId });
  return { kind: "added", id };
}

export async function editWebhook(
  deps: Pick<WebhookAdminDeps, "database">,
  id: string,
  input: EditWebhookInput,
): Promise<{ kind: "saved" | "not-found" | "organization" }> {
  const current = await getWebhook(deps.database, id);
  if (!current) return { kind: "not-found" };
  // A deleted organization's id may stay on the webhook; only new ones must exist.
  const added = input.organizationIds.filter((orgId) => !current.organizationIds.includes(orgId));
  if (!(await organizationsExist(deps.database, added))) return { kind: "organization" };
  return { kind: (await updateWebhook(deps.database, id, input)) ? "saved" : "not-found" };
}

export async function setWebhookEnabled(
  deps: Pick<WebhookAdminDeps, "database" | "sender">,
  id: string,
  enabled: boolean,
): Promise<{ kind: "enabled" | "disabled" | "not-found" }> {
  if (!(await updateWebhook(deps.database, id, { enabled }))) return { kind: "not-found" };
  if (enabled) deps.sender.kick();
  return { kind: enabled ? "enabled" : "disabled" };
}

export async function removeWebhook(
  deps: Pick<WebhookAdminDeps, "database">,
  id: string,
): Promise<{ kind: "deleted" | "not-found" }> {
  return { kind: (await deleteWebhook(deps.database, id)) ? "deleted" : "not-found" };
}

/** A verification event, now, whether or not webhooks are on: the admin checks the receiver. */
export async function sendTestEvent(
  deps: WebhookAdminDeps,
  id: string,
): Promise<
  { kind: "not-found" } | { kind: "service-disabled" } | ({ kind: "answered" } & VerificationResult)
> {
  const webhook = await getWebhook(deps.database, id);
  if (!webhook) return { kind: "not-found" };
  if (webhook.clientDisabled) return { kind: "service-disabled" };
  return { kind: "answered", ...(await sendVerificationEvent(deps, webhook)) };
}

export async function resendDelivery(
  deps: Pick<WebhookAdminDeps, "database" | "sender">,
  webhookId: string,
  deliveryId: string,
): Promise<{ kind: "queued" | "not-found" }> {
  if (!(await resendWebhookDelivery(deps.database, { webhookId, id: deliveryId }))) {
    return { kind: "not-found" };
  }
  deps.sender.kick();
  return { kind: "queued" };
}
