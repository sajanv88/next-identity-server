import type { ActivityEventType } from "@repo/db";

/** One event as the admin screens show it. */
export type ActivityItem = {
  id: string;
  at: Date;
  type: ActivityEventType;
  /** What happened, in words: "Signed in", "Token refused". */
  what: string;
  /** More about it: how they signed in, the grant. */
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
