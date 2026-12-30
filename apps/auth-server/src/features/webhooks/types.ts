import type { FieldErrors } from "@/shared/validation/field-errors";
import type { WebhookEventType } from "@/shared/webhooks/events";
import type { AddWebhookField, EditWebhookField } from "./schemas/webhook";

/** A webhook as the screens show it: dates as ISO 8601. */
export type WebhookRow = {
  id: string;
  clientId: string;
  /** The service's name, or its client ID when it has none. */
  service: string;
  serviceDisabled: boolean;
  url: string;
  events: string[];
  includePersonalData: boolean;
  /** Empty for every account. */
  organizationIds: string[];
  enabled: boolean;
  createdAt: string;
  lastDeliveredAt: string | null;
  failing: boolean;
};

export type OrganizationChoice = { id: string; name: string };

export type DeliveryStatus = "delivered" | "pending" | "retrying" | "refused" | "failed";

export type DeliveryRow = {
  id: string;
  eventType: string;
  status: DeliveryStatus;
  attempts: number;
  /** The receiver's last HTTP status, if it answered. */
  lastStatus: number | null;
  lastProblem: string | null;
  createdAt: string;
  nextAttemptAt: string | null;
};

export type ServiceChoice = { clientId: string; name: string };

/** Each event's token as a receiver decodes it, without and with personal data. */
export type EventPreviews = Record<WebhookEventType, { plain: string; personal: string }>;

export type AddWebhookValues = {
  clientId: string;
  url: string;
  events: string[];
  includePersonalData: boolean;
  organizationIds: string[];
};

export type AddWebhookState =
  | {
      status: "editing";
      values: AddWebhookValues;
      errors?: FieldErrors<AddWebhookField> | undefined;
      formError?: string | undefined;
      attempt: number;
    }
  | { status: "added"; id: string; attempt: number };

export type EditWebhookState =
  | {
      status: "editing";
      values: { events: string[]; includePersonalData: boolean; organizationIds: string[] };
      errors?: FieldErrors<EditWebhookField> | undefined;
      formError?: string | undefined;
      attempt: number;
    }
  | { status: "saved"; attempt: number };

/** What a button's action answers: done, or a sentence for the admin. */
export type ActionAnswer = { ok: true; message?: string } | { ok: false; message: string };
