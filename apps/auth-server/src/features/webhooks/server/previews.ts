import "server-only";
import {
  eventPayload,
  eventTypeUri,
  type Person,
  type WebhookEventData,
  type WebhookEventType,
} from "@/shared/webhooks/events";
import type { EventPreviews } from "../types";

// What each event looks like to a receiver, for the Add and Edit dialogs: the token's claims
// once its signature is checked, with made-up ids.

const OCCURRED_AT = new Date("2026-01-15T09:30:00Z");
const USER_ID = "5b1c2f9e-3d4a-4e6b-9f10-2a7c8d9e0f12";
const ADMIN_ID = "9e8d7c6b-5a4f-4e3d-8c2b-1a0f9e8d7c6b";
const ORGANIZATION_ID = "1f2e3d4c-5b6a-4978-8a9b-0c1d2e3f4a5b";
const PERSON: Person = { email: "alice@acme.example", emailVerified: true, name: "Alice Smith" };

const SAMPLES: { [T in WebhookEventType]: WebhookEventData[T] } = {
  "user.created": { user_id: USER_ID, via: "company", organization_id: ORGANIZATION_ID },
  "user.updated": {
    user_id: USER_ID,
    changed: ["email", "name"],
    by_directory: true,
    organization_id: ORGANIZATION_ID,
  },
  "user.signed_in": { user_id: USER_ID, auth_methods: "pwd otp mfa" },
  "user.signed_out_everywhere": { user_id: USER_ID, initiating_entity: "user" },
  "user.disabled": { user_id: USER_ID, until: "2026-02-01T00:00:00.000Z", actor_user_id: ADMIN_ID },
  "user.enabled": { user_id: USER_ID, actor_user_id: ADMIN_ID },
  "user.deleted": { user_id: USER_ID, actor_user_id: ADMIN_ID },
  "user.credential_changed": {
    user_id: USER_ID,
    credential_type: "password",
    change_type: "update",
    initiating_entity: "user",
  },
  "access.removed": { user_id: USER_ID, client_id: "crm", actor_user_id: ADMIN_ID },
  "client.created": {
    client_id: "crm",
    kind: "web",
    origin: "admins",
    actor_user_id: ADMIN_ID,
  },
  "client.updated": { client_id: "crm", actor_user_id: ADMIN_ID },
  "client.disabled": { client_id: "crm", actor_user_id: ADMIN_ID },
  "client.enabled": { client_id: "crm", actor_user_id: ADMIN_ID },
  "client.deleted": { client_id: "crm", actor_user_id: ADMIN_ID },
  "trusted_origin.added": { origin: "https://app.acme.example", actor_user_id: ADMIN_ID },
  "trusted_origin.removed": { origin: "https://app.acme.example", actor_user_id: ADMIN_ID },
};

function preview<T extends WebhookEventType>(issuer: string, type: T, person?: Person): string {
  const claims = {
    iss: issuer,
    aud: "<the service's client ID>",
    iat: Math.floor(OCCURRED_AT.getTime() / 1000),
    jti: "3f6c9a2e-7b1d-4c8e-a5f0-6d2b9e1c4a7f",
    events: {
      [eventTypeUri(issuer, type)]: eventPayload(type, SAMPLES[type], OCCURRED_AT, person),
    },
  };
  return JSON.stringify(claims, null, 2);
}

export function eventPreviews(issuer: string): EventPreviews {
  return Object.fromEntries(
    (Object.keys(SAMPLES) as WebhookEventType[]).map((type) => [
      type,
      { plain: preview(issuer, type), personal: preview(issuer, type, PERSON) },
    ]),
  ) as EventPreviews;
}
