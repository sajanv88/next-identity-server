// What webhooks can be sent about, and what each event says. Ids and fixed words only, as the
// activity log keeps them; a webhook with personal data also gets the person's email, its
// verification and name on user.* events. Nothing an admin typed is ever sent.

export const WEBHOOK_EVENT_TYPES = [
  "user.created",
  "user.updated",
  "user.signed_in",
  "user.signed_out_everywhere",
  "user.disabled",
  "user.enabled",
  "user.deleted",
  "user.credential_changed",
  "access.removed",
  "client.created",
  "client.updated",
  "client.disabled",
  "client.enabled",
  "client.deleted",
  "trusted_origin.added",
  "trusted_origin.removed",
] as const;

export type WebhookEventType = (typeof WEBHOOK_EVENT_TYPES)[number];

/** The webhooks screen and each webhook's page under it. */
export const WEBHOOKS_PAGE = "/admin/webhooks";

const RISC = "https://schemas.openid.net/secevent/risc/event-type";
const CAEP = "https://schemas.openid.net/secevent/caep/event-type";

// Where Shared Signals has the same event, receivers that speak it understand ours.
const STANDARD_TYPES: Partial<Record<WebhookEventType, string>> = {
  "user.disabled": `${RISC}/account-disabled`,
  "user.enabled": `${RISC}/account-enabled`,
  "user.deleted": `${RISC}/account-purged`,
  "user.signed_out_everywhere": `${CAEP}/session-revoked`,
  "user.credential_changed": `${CAEP}/credential-change`,
};

/** The event's type in the Security Event Token's `events`. */
export function eventTypeUri(issuer: string, type: WebhookEventType): string {
  return STANDARD_TYPES[type] ?? `${issuer}/events/${type}`;
}

export const carriesPersonalData = (type: string) => type.startsWith("user.");

/** Events about one account: what a webhook scoped to organizations is limited by. */
export const isAccountEvent = (type: string) =>
  type.startsWith("user.") || type === "access.removed";

/** What user.updated says changed. Only role is sent as itself; the rest is personal data. */
export type ProfileChange = "email" | "name" | "email_verified" | "role";

/** Who acted, when it wasn't the person themselves. */
type Actor = {
  actor_user_id?: string | undefined;
  actor_client_id?: string | undefined;
  organization_id?: string | undefined;
};

/** CAEP's word for who started it. */
export type InitiatingEntity = "admin" | "user" | "policy" | "system";

export type UserCreatedVia = "sign_up" | "social" | "company" | "directory" | "other";

type ClientEvent = { client_id: string } & Actor;

export type WebhookEventData = {
  "user.created": { user_id: string; via: UserCreatedVia; organization_id?: string | undefined };
  "user.updated": {
    user_id: string;
    changed: ProfileChange[];
    /** The role now, when it changed. */
    role?: string | undefined;
    by_directory?: boolean | undefined;
  } & Actor;
  "user.signed_in": {
    user_id: string;
    auth_methods?: string | undefined;
    organization_id?: string | undefined;
  };
  "user.signed_out_everywhere": { user_id: string; initiating_entity: InitiatingEntity } & Actor;
  "user.disabled": {
    user_id: string;
    /** When the account opens again by itself; none is until someone enables it. */
    until?: string | undefined;
    by_directory?: boolean | undefined;
  } & Actor;
  "user.enabled": {
    user_id: string;
    by_directory?: boolean | undefined;
    /** A timed disable that ran out, sent at its end rather than by anyone. */
    expired?: boolean | undefined;
  } & Actor;
  "user.deleted": { user_id: string } & Actor;
  "user.credential_changed": {
    user_id: string;
    credential_type: "password" | "app" | "fido2-platform";
    change_type: "create" | "update" | "delete";
    initiating_entity: InitiatingEntity;
  } & Actor;
  "access.removed": { user_id: string; client_id: string } & Actor;
  "client.created": ClientEvent & {
    kind: "web" | "public" | "service";
    origin: "admins" | "registration" | "metadata";
  };
  "client.updated": ClientEvent;
  "client.disabled": ClientEvent;
  "client.enabled": ClientEvent;
  "client.deleted": ClientEvent;
  "trusted_origin.added": { origin: string } & Actor;
  "trusted_origin.removed": { origin: string } & Actor;
};

export type Person = {
  email: string;
  emailVerified: boolean;
  name: string;
  /** For scoping only, never sent: a server admin is no organization's. */
  role?: string | undefined;
};

/**
 * The event as it's stored and signed: the data without empty fields, when it happened, the
 * subject Shared Signals receivers look for, and the person when the webhook asked for them.
 */
export function eventPayload<T extends WebhookEventType>(
  type: T,
  data: WebhookEventData[T],
  occurredAt: Date,
  person: Person | undefined,
): Record<string, unknown> {
  const payload: Record<string, unknown> = Object.fromEntries(
    Object.entries(data).filter(([, value]) => value !== undefined && value !== false),
  );
  payload.occurred_at = occurredAt.toISOString();
  const userId = "user_id" in data ? data.user_id : undefined;
  if (userId && STANDARD_TYPES[type]) {
    payload.subject = { format: "opaque", id: userId };
    payload.event_timestamp = Math.floor(occurredAt.getTime() / 1000);
  }
  if (person && carriesPersonalData(type)) {
    payload.email = person.email;
    payload.email_verified = person.emailVerified;
    payload.name = person.name;
  }
  return payload;
}
