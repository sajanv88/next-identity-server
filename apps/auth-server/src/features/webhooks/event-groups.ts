import type { WebhookEventType } from "@/shared/webhooks/events";

export type EventChoice = { type: WebhookEventType; label: string };

/** The events as the Add and Edit dialogs group them. */
export const EVENT_GROUPS: { label: string; events: EventChoice[] }[] = [
  {
    label: "Accounts",
    events: [
      { type: "user.created", label: "An account was created" },
      { type: "user.updated", label: "An account's email, name, verification or role changed" },
      { type: "user.disabled", label: "An account was disabled" },
      { type: "user.enabled", label: "An account was enabled again" },
      { type: "user.deleted", label: "An account was deleted" },
      { type: "user.credential_changed", label: "A password, passkey or two-factor changed" },
    ],
  },
  {
    label: "Sign-in",
    events: [
      { type: "user.signed_in", label: "Someone signed in" },
      { type: "user.signed_out_everywhere", label: "Someone was signed out everywhere" },
      { type: "access.removed", label: "An app's access to someone was removed" },
    ],
  },
  {
    label: "Apps",
    events: [
      { type: "client.created", label: "An OIDC client was added" },
      { type: "client.updated", label: "An OIDC client was changed" },
      { type: "client.disabled", label: "An OIDC client was disabled" },
      { type: "client.enabled", label: "An OIDC client was enabled again" },
      { type: "client.deleted", label: "An OIDC client was deleted" },
    ],
  },
  {
    label: "Trusted origins",
    events: [
      { type: "trusted_origin.added", label: "A trusted origin was added" },
      { type: "trusted_origin.removed", label: "A trusted origin was removed" },
    ],
  },
];
