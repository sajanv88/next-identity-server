import type { ActivityEventType } from "@repo/db";

export type ActivityPerson =
  | { kind: "account"; id: string; name: string; email: string }
  | { kind: "deleted" }
  | { kind: "none" };

export type ActivityItem = {
  id: string;
  at: Date;
  type: ActivityEventType;
  what: string;
  how: string | undefined;
  person: ActivityPerson;
  /** For a switch of account: the person switched from. */
  switchedFrom: ActivityPerson | undefined;
  app: { clientId: string; name: string; rowId: string | undefined } | undefined;
  resources: string[];
  scopes: string[];
  /** Undefined when it went through; else the code it was refused with. */
  refusal: string | undefined;
  ip: string | undefined;
};
