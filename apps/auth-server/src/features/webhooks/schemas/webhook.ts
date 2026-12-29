import * as v from "valibot";
import { WEBHOOK_EVENT_TYPES } from "@/shared/webhooks/events";

const EventsSchema = v.pipe(
  v.array(v.picklist(WEBHOOK_EVENT_TYPES, "Choose events from the list.")),
  v.minLength(1, "Choose at least one event."),
  v.transform((events) => [...new Set(events)]),
);

export const AddWebhookSchema = v.object({
  clientId: v.pipe(v.string(), v.trim(), v.minLength(1, "Choose the service it's for.")),
  url: v.pipe(
    v.string(),
    v.trim(),
    v.minLength(1, "Enter the URL to send events to."),
    v.maxLength(2048, "That URL is too long."),
    v.url("Enter a full URL, such as https://billing.example.com/identity-events."),
  ),
  events: EventsSchema,
  includePersonalData: v.boolean(),
});

export type AddWebhookInput = v.InferOutput<typeof AddWebhookSchema>;
export type AddWebhookField = keyof typeof AddWebhookSchema.entries;
export const ADD_WEBHOOK_FIELDS = [
  "clientId",
  "url",
  "events",
] as const satisfies readonly AddWebhookField[];

export const EditWebhookSchema = v.object({
  events: EventsSchema,
  includePersonalData: v.boolean(),
});

export type EditWebhookInput = v.InferOutput<typeof EditWebhookSchema>;
export type EditWebhookField = keyof typeof EditWebhookSchema.entries;

export const WebhookIdSchema = v.pipe(v.string(), v.uuid());

export const SwitchSchema = v.boolean();
