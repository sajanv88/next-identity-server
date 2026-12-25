import type { ActivityEventType } from "@repo/db";

export type ActivityItem = {
  id: string;
  at: Date;
  type: ActivityEventType;
  what: string;
  how: string | undefined;
  person:
    | { kind: "account"; id: string; name: string; email: string }
    | { kind: "deleted" }
    | { kind: "none" };
  app: { clientId: string; name: string; rowId: string | undefined } | undefined;
  resources: string[];
  scopes: string[];
  /** Undefined when it went through; else the code it was refused with. */
  refusal: string | undefined;
  ip: string | undefined;
};
